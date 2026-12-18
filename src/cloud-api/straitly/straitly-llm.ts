import dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import { isEmpty } from "lodash";
import moment from "moment";
import { OpenAI, ClientOptions } from "openai";
import {
  maxToolRounds,
  shouldResetChatHistory,
  systemPrompt,
  updateLastMessageTime,
} from "../../config/llm-config";
import { FunctionCall, Message, ToolReturnTag } from "../../type";
import { combineFunction, formatToolResultsForLog } from "../../utils";
import { llmFuncMap, llmTools } from "../../config/llm-tools";
import {
  ChatWithLLMStreamFunction,
  SummaryTextWithLLMFunction,
} from "../interface";
import { chatHistoryDir } from "../../utils/dir";
import { captureTurnPhoto, messagesWithTurnPhoto, TurnPhoto } from "../turn-photo";
import { proxyFetch } from "../proxy-fetch";
import {
  extractToolResponse,
  stimulateStreamResponse,
} from "../../config/common";
import { compactMessagesForContextWindow } from "../context-window";
import { chatTurn } from "../chat-turn";

dotenv.config();

const straitlyApiKey = process.env.STRAITLY_API_KEY || "";
const straitlyModel =
  process.env.STRAITLY_LLM_MODEL || "deepseek/deepseek-v4-1-flash-1017";
const straitlyEnableTools =
  (process.env.STRAITLY_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const straitlyUseStream =
  (process.env.STRAITLY_USE_STREAM || "true").toLowerCase() === "true";
const straitlyMaxMessagesLength = parseInt(
  process.env.STRAITLY_MAX_MESSAGES_LENGTH || "0",
  10,
);

const straitlyOptions: ClientOptions = {
  apiKey: straitlyApiKey,
  baseURL: "https://api.straitly.ai/v1",
  fetch: proxyFetch as any,
};

const straitly = straitlyApiKey
  ? new OpenAI(straitlyOptions)
  : null;

let straitlyModelContextCache: Record<string, number> | null = null;

const resolveStraitlyContextWindow = async (): Promise<number | undefined> => {
  if (!straitlyModelContextCache) {
    straitlyModelContextCache = {};
    // The public catalog at straitly.ai needs no key; /v1/models does.
    const url = "https://straitly.ai/api/catalog";
    try {
      const response = await proxyFetch(url, {
        signal: AbortSignal.timeout(10_000),
      } as any);
      const payload = await response.json();
      for (const modelInfo of payload?.models || []) {
        const contextLength = Number(modelInfo?.context);
        if (modelInfo?.id && Number.isFinite(contextLength) && contextLength > 0) {
          straitlyModelContextCache[modelInfo.id] = contextLength;
        }
      }
    } catch (error: any) {
      console.log(`[Straitly] Could not load ${url}:`, error.message);
    }
  }
  return straitlyModelContextCache[straitlyModel];
};

const chatHistoryFileName = `straitly_chat_history_${moment().format(
  "YYYY-MM-DD_HH-mm-ss",
)}.json`;

const messages: Message[] = [
  {
    role: "system",
    content: systemPrompt,
  },
];

// The first message of the current prompt. Trimming to STRAITLY_MAX_MESSAGES_LENGTH
// only removes history before it, so a tool follow-up keeps the user's question.
let turnStart: Message | null = null;
// Changes with every new turn and reset. A tool exchange that finishes after
// its turn was replaced is dropped instead of being written into newer history.
let historyGeneration = 0;

// The current prompt is the last user message plus the context (memory, RAG)
// sent just before it. Anything earlier in the input, such as a conversation
// restored on a HAT+ session switch, is history and may be trimmed.
const currentPromptStart = (input: Message[]): Message | null => {
  let start = input.map((msg) => msg.role).lastIndexOf("user");
  if (start < 0) return input[0] ?? null;
  while (start > 0 && input[start - 1].role === "system") start--;
  return input[start];
};

const resetChatHistory = (): void => {
  historyGeneration++;
  turnStart = null;
  messages.length = 0;
  messages.push({
    role: "system",
    content: systemPrompt,
  });
};

const chatWithLLMStream: ChatWithLLMStreamFunction<TurnPhoto> = async (
  inputMessages: Message[] = [],
  partialCallback: (partial: string) => void,
  endCallback: () => void,
  partialThinkingCallback?: (partialThinking: string) => void,
  invokeFunctionCallback?: (functionName: string, result?: string) => void,
  toolCallRounds = 0,
  turnPhoto?: TurnPhoto,
): Promise<void> => {
  const canCallTools = toolCallRounds < maxToolRounds;
  if (!straitly) {
    console.error("[Straitly] API key is not set.");
    endCallback();
    return;
  }
  const isNewTurn = toolCallRounds === 0;
  // Only a new user turn may reset the history: a tool follow-up re-enters
  // here, and resetting then would drop the assistant call its results answer.
  if (isNewTurn && shouldResetChatHistory()) {
    resetChatHistory();
  }
  if (isNewTurn) historyGeneration++;
  const generation = historyGeneration;
  const isStale = (): boolean => generation !== historyGeneration;
  updateLastMessageTime();
  // Set while a voice turn is active; aborted when the user interrupts it.
  const signal = chatTurn.getStore();
  let endResolve: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    endResolve = resolve;
  }).finally(() => {
    fs.writeFileSync(
      path.join(chatHistoryDir, chatHistoryFileName),
      JSON.stringify(messages, null, 2),
    );
  });
  if (isNewTurn) {
    turnStart = currentPromptStart(inputMessages);
  }
  messages.push(...inputMessages);
  // Trim messages to max length (keep first system prompt + last N messages),
  // never dropping any part of the current turn.
  if (
    straitlyMaxMessagesLength > 0 &&
    messages.length > straitlyMaxMessagesLength + 1
  ) {
    let start = messages.length - straitlyMaxMessagesLength;
    const turnStartIndex = turnStart ? messages.indexOf(turnStart) : -1;
    if (turnStartIndex > 0) {
      start = Math.min(start, turnStartIndex);
    }
    // Include the initiating assistant call and all its parallel tool results.
    while (start > 1 && messages[start].role === "tool") {
      start--;
    }
    messages.splice(1, start - 1);
  }
  await compactMessagesForContextWindow({
    provider: "straitly",
    model: straitlyModel,
    messages,
    tools: straitlyEnableTools && canCallTools ? llmTools : undefined,
    contextWindowResolver: resolveStraitlyContextWindow,
    invokeFunctionCallback,
  });

  // A cancelled or replaced turn ends here: nothing more is recorded, run or
  // requested.
  const endIfCancelled = (): boolean => {
    if (!signal?.aborted && !isStale()) return false;
    console.log("[Straitly] Turn cancelled; skipping the rest of it.");
    endResolve();
    endCallback();
    return true;
  };
  if (endIfCancelled()) return promise;

  if (isNewTurn && useCapturedImageInChat) {
    turnPhoto = captureTurnPhoto(inputMessages);
  }
  const requestMessages = messagesWithTurnPhoto(messages, turnPhoto);
  const requestOptions = signal ? { signal } : undefined;
  let answer = "";
  let functionCalls: FunctionCall[] = [];
  try {
    if (straitlyUseStream) {
      const chatCompletion = await straitly.chat.completions.create({
        model: straitlyModel,
        messages: requestMessages as any,
        stream: true,
        tools: straitlyEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const functionCallsPackages: any[] = [];
      for await (const chunk of chatCompletion) {
        if (signal?.aborted) break;
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          partialCallback(delta.content);
          answer += delta.content;
        }
        if (delta.tool_calls) {
          functionCallsPackages.push(...delta.tool_calls);
        }
      }
      functionCalls = combineFunction(functionCallsPackages);
    } else {
      const chatCompletion = await straitly.chat.completions.create({
        model: straitlyModel,
        messages: requestMessages as any,
        stream: false,
        tools: straitlyEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const msg = chatCompletion.choices?.[0]?.message;
      if (msg) {
        answer = msg.content || "";
        partialCallback(answer);
        // Complete tool calls have no streaming fragment index.
        functionCalls = ((msg.tool_calls as any[]) || []).map(
          (call: any, i: number) => ({ ...call, index: call.index ?? i }),
        );
      }
    }
  } catch (error: any) {
    if (endIfCancelled()) return promise;
    console.log("[Straitly] Error during chat completion:", error?.message);
    endResolve();
    endCallback();
    return promise;
  }
  if (endIfCancelled()) return promise;
  if (!straitlyEnableTools || !canCallTools) functionCalls = [];
  const assistantMessage: Message = {
    role: "assistant",
    content: answer,
    tool_calls: isEmpty(functionCalls) ? undefined : functionCalls,
  };
  if (isEmpty(functionCalls)) {
    messages.push(assistantMessage);
  } else {
    const results = await Promise.all(
      functionCalls.map(async (call: FunctionCall) => {
        const {
          function: { arguments: argString, name },
          id,
        } = call;
        if (signal?.aborted || isStale()) {
          return [id, `The turn was cancelled; ${name} was not run.`];
        }
        let args: Record<string, any> = {};
        try {
          args = JSON.parse(argString || "{}");
        } catch (err: any) {
          // Never run a tool on malformed arguments: report it to the model.
          console.error(
            `[Straitly] Error parsing arguments for function ${name}:`,
            argString,
          );
          return [
            id,
            `Error: the arguments for ${name} are not valid JSON (${err?.message}). The tool was not run.`,
          ];
        }
        const func = llmFuncMap[name! as string];
        invokeFunctionCallback?.(name! as string);
        if (func) {
          return [
            id,
            await func(args)
              .then((res) => {
                invokeFunctionCallback?.(name! as string, res);
                return res;
              })
              .catch((err) => {
                console.error(
                  `[Straitly] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[Straitly] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[Straitly] call results: ", formatToolResultsForLog(results, functionCalls));
    const newMessages: Message[] = results.map(([id, result]: any) => ({
      role: "tool",
      content: result as string,
      tool_call_id: id as string,
    }));

    const describeMessage = newMessages.find((msg) =>
      msg.content.startsWith(ToolReturnTag.Response),
    );
    const responseContent = extractToolResponse(
      describeMessage?.content || "",
    );
    // The tool call stays out of shared history until its results are ready,
    // so another turn never sees a call without its results.
    if (isStale()) {
      console.log("[Straitly] A newer turn started; dropping this tool exchange.");
      endResolve();
      endCallback();
      return promise;
    }
    messages.push(assistantMessage, ...newMessages);
    if (endIfCancelled()) return promise;
    if (responseContent) {
      messages.push({ role: "assistant", content: responseContent });
      await stimulateStreamResponse({
        content: responseContent,
        partialCallback,
        endResolve,
        endCallback,
      });
      return;
    }

    // The call and its results are already in history.
    await chatWithLLMStream(
      [],
      partialCallback,
      () => {
        endResolve();
        endCallback();
      },
      partialThinkingCallback,
      invokeFunctionCallback,
      toolCallRounds + 1,
      turnPhoto,
    );
    return;
  }
  endResolve();
  endCallback();
  return promise;
};

const summaryTextWithLLM: SummaryTextWithLLMFunction = async (
  text: string,
  promptPrefix: string,
): Promise<string> => {
  if (!straitly) {
    console.error("[Straitly] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await straitly.chat.completions
    .create({
      model: straitlyModel,
      messages: [
        {
          role: "system",
          content: promptPrefix,
        },
        {
          role: "user",
          content: text,
        },
      ],
      stream: false,
    })
    .catch((error) => {
      console.log("[Straitly] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[Straitly] summary:", summary);
    return summary;
  } else {
    console.log("[Straitly] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
