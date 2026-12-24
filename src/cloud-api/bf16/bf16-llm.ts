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
import { fetchModelCatalog } from "../model-catalog";
import { proxyFetch } from "../proxy-fetch";
import {
  extractToolResponse,
  stimulateStreamResponse,
} from "../../config/common";
import { compactMessagesForContextWindow } from "../context-window";
import { chatTurn } from "../chat-turn";

dotenv.config();

const bf16ApiKey = process.env.BF16_API_KEY?.trim() || "";
const bf16Model =
  process.env.BF16_LLM_MODEL?.trim() || "deepseek/deepseek-v4.1-flash-uncensored-fast";
const bf16EnableTools =
  (process.env.BF16_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const bf16UseStream =
  (process.env.BF16_USE_STREAM || "true").toLowerCase() === "true";
const bf16MaxMessagesLength = parseInt(
  process.env.BF16_MAX_MESSAGES_LENGTH || "0",
  10,
);

const bf16Options: ClientOptions = {
  apiKey: bf16ApiKey,
  baseURL: "https://api.bf16.ai/v1",
  fetch: proxyFetch as any,
};

const bf16 = bf16ApiKey
  ? new OpenAI(bf16Options)
  : null;

const resolveBf16ContextWindow = async (): Promise<number | undefined> => {
  const models = await fetchModelCatalog("https://api.bf16.ai/v1/models");
  const model = models.find((item) => item?.id === bf16Model);
  const limit = Number(model?.context_window ?? model?.context_length);
  return Number.isFinite(limit) && limit > 0 ? limit : undefined;
};

const chatHistoryFileName = `bf16_chat_history_${moment().format(
  "YYYY-MM-DD_HH-mm-ss",
)}.json`;

const messages: Message[] = [
  {
    role: "system",
    content: systemPrompt,
  },
];

// The first message of the current prompt. Trimming to BF16_MAX_MESSAGES_LENGTH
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
  if (!bf16) {
    console.error("[BF16] API key is not set.");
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
    bf16MaxMessagesLength > 0 &&
    messages.length > bf16MaxMessagesLength + 1
  ) {
    let start = messages.length - bf16MaxMessagesLength;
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
    provider: "bf16",
    model: bf16Model,
    messages,
    tools: bf16EnableTools && canCallTools ? llmTools : undefined,
    contextWindowResolver: resolveBf16ContextWindow,
    invokeFunctionCallback,
  });

  // A cancelled or replaced turn ends here: nothing more is recorded, run or
  // requested.
  const endIfCancelled = (): boolean => {
    if (!signal?.aborted && !isStale()) return false;
    console.log("[BF16] Turn cancelled; skipping the rest of it.");
    endResolve();
    endCallback();
    return true;
  };
  if (endIfCancelled()) return promise;

  const emitPartial = (partial: string): void => {
    if (!signal?.aborted && !isStale()) {
      partialCallback(partial);
    }
  };

  if (isNewTurn && useCapturedImageInChat) {
    turnPhoto = captureTurnPhoto(inputMessages);
  }
  const requestMessages = messagesWithTurnPhoto(messages, turnPhoto);
  const requestOptions = signal ? { signal } : undefined;
  let answer = "";
  let functionCalls: FunctionCall[] = [];
  let finishReason: string | null | undefined;
  let hasUnindexedToolCall = false;
  try {
    if (bf16UseStream) {
      const chatCompletion = await bf16.chat.completions.create({
        model: bf16Model,
        messages: requestMessages as any,
        stream: true,
        tools: bf16EnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const functionCallsPackages: any[] = [];
      for await (const chunk of chatCompletion) {
        if (signal?.aborted || isStale()) break;
        const choice = chunk.choices?.[0];
        // Usage-only chunks may follow the terminal choice.
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        const delta = choice?.delta;
        if (!delta) continue;
        if (delta.content) {
          emitPartial(delta.content);
          answer += delta.content;
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (
              typeof tc?.index !== "number" ||
              !Number.isInteger(tc.index) ||
              tc.index < 0
            ) {
              hasUnindexedToolCall = true;
            }
          }
          functionCallsPackages.push(...delta.tool_calls);
        }
      }
      functionCalls = combineFunction(functionCallsPackages);
    } else {
      const chatCompletion = await bf16.chat.completions.create({
        model: bf16Model,
        messages: requestMessages as any,
        stream: false,
        tools: bf16EnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const choice = chatCompletion.choices?.[0];
      finishReason = choice?.finish_reason;
      const msg = choice?.message;
      if (msg) {
        answer = msg.content || "";
        if (answer) emitPartial(answer);
        // Complete tool calls have no streaming fragment index.
        functionCalls = ((msg.tool_calls as any[]) || []).map(
          (call: any, i: number) =>
            call ? { ...call, index: call.index ?? i } : call,
        );
      }
    }
  } catch (error: any) {
    if (endIfCancelled()) return promise;
    console.log("[BF16] Error during chat completion:", error?.message);
    endResolve();
    endCallback();
    return promise;
  }
  if (endIfCancelled()) return promise;
  if (!bf16EnableTools || !canCallTools) {
    functionCalls = [];
    hasUnindexedToolCall = false;
  }
  const hasToolCalls = !isEmpty(functionCalls) || hasUnindexedToolCall;
  if (!hasToolCalls) {
    if (answer) {
      messages.push({
        role: "assistant",
        content: answer,
      });
    }
  } else {
    // A truncated or unconfirmed response can still hold valid JSON for a device action.
    if (finishReason !== "tool_calls") {
      console.error(
        `[BF16] Skipping unconfirmed tool call(s) (finish_reason=${String(finishReason)}). No tools were run.`,
      );
      endResolve();
      endCallback();
      return promise;
    }
    const materializedCalls = Array.from(functionCalls);
    if (
      hasUnindexedToolCall ||
      materializedCalls.length === 0 ||
      materializedCalls.some((call) => !call?.id || !call.function?.name)
    ) {
      console.error(
        "[BF16] Skipping incomplete tool call(s). No tools were run.",
      );
      endResolve();
      endCallback();
      return promise;
    }
    const assistantMessage: Message = {
      role: "assistant",
      content: answer,
      tool_calls: materializedCalls,
    };
    const results = await Promise.all(
      materializedCalls.map(async (call: FunctionCall) => {
        const {
          function: { arguments: argString, name },
          id,
        } = call;
        if (signal?.aborted || isStale()) {
          return [id, `The turn was cancelled; ${name} was not run.`];
        }
        if (typeof argString !== "string" || argString.trim() === "") {
          console.error(
            `[BF16] Missing or empty arguments for function ${name}:`,
            argString,
          );
          return [
            id,
            `Error: the arguments for ${name} are missing or empty. The tool was not run.`,
          ];
        }
        let args: Record<string, any>;
        try {
          const parsed = JSON.parse(argString);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            console.error(
              `[BF16] Non-object arguments for function ${name}:`,
              argString,
            );
            return [
              id,
              `Error: the arguments for ${name} must be a JSON object. The tool was not run.`,
            ];
          }
          args = parsed;
        } catch (err: any) {
          // Never run a tool on malformed arguments: report it to the model.
          console.error(
            `[BF16] Error parsing arguments for function ${name}:`,
            argString,
          );
          return [
            id,
            `Error: the arguments for ${name} are not valid JSON (${err?.message}). The tool was not run.`,
          ];
        }
        const func =
          name && Object.prototype.hasOwnProperty.call(llmFuncMap, name)
            ? llmFuncMap[name]
            : undefined;
        if (func) {
          invokeFunctionCallback?.(name! as string);
          return [
            id,
            await func(args)
              .then((res) => {
                invokeFunctionCallback?.(name! as string, res);
                return res;
              })
              .catch((err) => {
                console.error(
                  `[BF16] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[BF16] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[BF16] call results: ", formatToolResultsForLog(results, materializedCalls));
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
      console.log("[BF16] A newer turn started; dropping this tool exchange.");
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
        partialCallback: emitPartial,
        endResolve,
        endCallback,
      });
      return promise;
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
  if (!bf16) {
    console.error("[BF16] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await bf16.chat.completions
    .create({
      model: bf16Model,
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
      console.log("[BF16] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[BF16] summary:", summary);
    return summary;
  } else {
    console.log("[BF16] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
