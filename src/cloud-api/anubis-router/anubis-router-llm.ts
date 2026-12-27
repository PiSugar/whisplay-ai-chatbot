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

const anubisRouterApiKey = process.env.ANUBIS_ROUTER_API_KEY || "";
const anubisRouterModel =
  process.env.ANUBIS_ROUTER_LLM_MODEL || "deepseek/deepseek-v4.1-flash";
const anubisRouterEnableTools =
  (process.env.ANUBIS_ROUTER_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const anubisRouterUseStream =
  (process.env.ANUBIS_ROUTER_USE_STREAM || "true").toLowerCase() === "true";
const anubisRouterMaxMessagesLength = parseInt(
  process.env.ANUBIS_ROUTER_MAX_MESSAGES_LENGTH || "0",
  10,
);

const anubisRouterOptions: ClientOptions = {
  apiKey: anubisRouterApiKey,
  baseURL: "https://api.anubisrouter.com/v1",
  fetch: proxyFetch as any,
};

const anubisRouter = anubisRouterApiKey
  ? new OpenAI(anubisRouterOptions)
  : null;

const chatHistoryFileName = `anubis_router_chat_history_${moment().format(
  "YYYY-MM-DD_HH-mm-ss",
)}.json`;

const messages: Message[] = [
  {
    role: "system",
    content: systemPrompt,
  },
];

// The first message of the current prompt. Trimming to ANUBIS_ROUTER_MAX_MESSAGES_LENGTH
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
  if (!anubisRouter) {
    console.error("[Anubis Router] API key is not set.");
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
    anubisRouterMaxMessagesLength > 0 &&
    messages.length > anubisRouterMaxMessagesLength + 1
  ) {
    let start = messages.length - anubisRouterMaxMessagesLength;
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
    provider: "anubis-router",
    model: anubisRouterModel,
    messages,
    tools: anubisRouterEnableTools && canCallTools ? llmTools : undefined,
    invokeFunctionCallback,
  });

  // A cancelled or replaced turn ends here: nothing more is recorded, run or
  // requested.
  const endIfCancelled = (): boolean => {
    if (!signal?.aborted && !isStale()) return false;
    console.log("[Anubis Router] Turn cancelled; skipping the rest of it.");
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
  // Tools run only when the model confirms its calls are complete.
  let finishReason: string | null | undefined;
  // A streamed fragment that can't be matched to one call: it has no usable
  // index, or it names another function than the call it continues.
  let hasInvalidToolFragment = false;
  try {
    if (anubisRouterUseStream) {
      const chatCompletion = await anubisRouter.chat.completions.create({
        model: anubisRouterModel,
        messages: requestMessages as any,
        stream: true,
        tools: anubisRouterEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const functionCallsPackages: any[] = [];
      const callNames = new Map<number, string>();
      for await (const chunk of chatCompletion) {
        if (signal?.aborted || isStale()) break;
        const choice = chunk.choices?.[0];
        // A usage-only chunk may follow the one that carries finish_reason.
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        const delta = choice?.delta;
        if (!delta) continue;
        if (delta.content) {
          partialCallback(delta.content);
          answer += delta.content;
        }
        for (const fragment of delta.tool_calls ?? []) {
          const { index } = fragment;
          const name = fragment.function?.name;
          const callName = callNames.get(index) || name;
          // Ids are not compared: some servers send a new one with every fragment.
          if (!Number.isInteger(index) || index < 0 || (name && name !== callName)) {
            hasInvalidToolFragment = true;
          }
          if (callName) callNames.set(index, callName);
          functionCallsPackages.push(fragment);
        }
      }
      // Array.from turns skipped indices into undefined entries, so the check
      // below sees them (Array.some passes over the holes).
      functionCalls = hasInvalidToolFragment
        ? []
        : Array.from(combineFunction(functionCallsPackages));
    } else {
      const chatCompletion = await anubisRouter.chat.completions.create({
        model: anubisRouterModel,
        messages: requestMessages as any,
        stream: false,
        tools: anubisRouterEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      finishReason = chatCompletion.choices?.[0]?.finish_reason;
      const msg = chatCompletion.choices?.[0]?.message;
      if (msg) {
        answer = msg.content || "";
        if (!signal?.aborted && !isStale()) partialCallback(answer);
        // Complete tool calls have no streaming fragment index.
        functionCalls = ((msg.tool_calls as any[]) || []).map(
          (call: any, i: number) => ({ ...call, index: call.index ?? i }),
        );
      }
    }
  } catch (error: any) {
    if (endIfCancelled()) return promise;
    console.log("[Anubis Router] Error during chat completion:", error?.message);
    endResolve();
    endCallback();
    return promise;
  }
  if (endIfCancelled()) return promise;
  if (!anubisRouterEnableTools || !canCallTools) {
    functionCalls = [];
    hasInvalidToolFragment = false;
  }
  // A truncated or filtered response can still hold tool calls that parse as
  // valid JSON. Without a confirmed completion, no device action runs.
  if (
    hasInvalidToolFragment ||
    (!isEmpty(functionCalls) &&
      (finishReason !== "tool_calls" ||
        functionCalls.some((call) => !call?.id || !call.function?.name)))
  ) {
    console.error(
      `[Anubis Router] Tool calls were incomplete or not confirmed (finish_reason: ${finishReason}). No tools were run.`,
    );
    if (answer) messages.push({ role: "assistant", content: answer });
    endResolve();
    endCallback();
    return promise;
  }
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
        if (!argString) {
          console.error(`[Anubis Router] Missing arguments for function ${name}`);
          return [id, `Error: no arguments were sent for ${name}. The tool was not run.`];
        }
        let args: Record<string, any>;
        try {
          args = JSON.parse(argString);
        } catch (err: any) {
          // Never run a tool on malformed arguments: report it to the model.
          console.error(
            `[Anubis Router] Error parsing arguments for function ${name}:`,
            argString,
          );
          return [
            id,
            `Error: the arguments for ${name} are not valid JSON (${err?.message}). The tool was not run.`,
          ];
        }
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          return [id, `Error: ${name} expects a JSON object of arguments. The tool was not run.`];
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
                  `[Anubis Router] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[Anubis Router] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[Anubis Router] call results: ", formatToolResultsForLog(results, functionCalls));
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
      console.log("[Anubis Router] A newer turn started; dropping this tool exchange.");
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
        // Stop speaking once the turn is interrupted or replaced.
        shouldStop: () => Boolean(signal?.aborted) || isStale(),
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
  if (!anubisRouter) {
    console.error("[Anubis Router] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await anubisRouter.chat.completions
    .create({
      model: anubisRouterModel,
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
      console.log("[Anubis Router] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[Anubis Router] summary:", summary);
    return summary;
  } else {
    console.log("[Anubis Router] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
