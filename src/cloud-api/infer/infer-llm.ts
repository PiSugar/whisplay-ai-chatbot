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

const inferApiKey = process.env.INFER_API_KEY || "";
const inferModel =
  process.env.INFER_LLM_MODEL || "infer/gpt-6.3-astra:low-cost";
const inferEnableTools =
  (process.env.INFER_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const inferUseStream =
  (process.env.INFER_USE_STREAM || "true").toLowerCase() === "true";
const inferMaxMessagesLength = parseInt(
  process.env.INFER_MAX_MESSAGES_LENGTH || "0",
  10,
);

const inferOptions: ClientOptions = {
  apiKey: inferApiKey,
  baseURL: "https://infer.flow7.org/v1",
  fetch: proxyFetch as any,
};

const infer = inferApiKey
  ? new OpenAI(inferOptions)
  : null;

// The catalog lists each route of a model under its own selector. A route that
// publishes no context window uses the model's, and the window stays within
// Infer's input character limit (4 characters per token).
const resolveInferContextWindow = async (): Promise<number | undefined> => {
  const models = await fetchModelCatalog("https://infer.flow7.org/api/public/catalog", undefined, "models");
  for (const model of models) {
    const route = Object.values(model?.tiers ?? {}).find(tier => tier?.selector === inferModel);
    if (!route) continue;
    const tokens = Number(route.runtime?.max_context_tokens || model.runtime?.max_context_tokens);
    const characters = Number(route.runtime?.max_input_characters);
    return characters > 0 ? Math.min(tokens, Math.floor(characters / 4)) : tokens;
  }
};

const chatHistoryFileName = `infer_chat_history_${moment().format(
  "YYYY-MM-DD_HH-mm-ss",
)}.json`;

const messages: Message[] = [
  {
    role: "system",
    content: systemPrompt,
  },
];

// The first message of the current prompt. Trimming to INFER_MAX_MESSAGES_LENGTH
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
  if (!infer) {
    console.error("[Infer] API key is not set.");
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
    inferMaxMessagesLength > 0 &&
    messages.length > inferMaxMessagesLength + 1
  ) {
    let start = messages.length - inferMaxMessagesLength;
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
    provider: "infer",
    model: inferModel,
    messages,
    tools: inferEnableTools && canCallTools ? llmTools : undefined,
    contextWindowResolver: resolveInferContextWindow,
    invokeFunctionCallback,
  });

  // A cancelled or replaced turn ends here: nothing more is recorded, run or
  // requested.
  const endIfCancelled = (): boolean => {
    if (!signal?.aborted && !isStale()) return false;
    console.log("[Infer] Turn cancelled; skipping the rest of it.");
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
  // A streamed fragment without a usable index can't be matched to its call.
  let hasInvalidToolIndex = false;
  try {
    if (inferUseStream) {
      const chatCompletion = await infer.chat.completions.create({
        model: inferModel,
        messages: requestMessages as any,
        stream: true,
        tools: inferEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const functionCallsPackages: any[] = [];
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
        if (delta.tool_calls) {
          if (delta.tool_calls.some((tc) => !Number.isInteger(tc?.index) || tc.index < 0)) {
            hasInvalidToolIndex = true;
          }
          functionCallsPackages.push(...delta.tool_calls);
        }
      }
      // Array.from turns skipped indices into undefined entries, so the check
      // below sees them (Array.some passes over the holes).
      functionCalls = hasInvalidToolIndex
        ? []
        : Array.from(combineFunction(functionCallsPackages));
    } else {
      const chatCompletion = await infer.chat.completions.create({
        model: inferModel,
        messages: requestMessages as any,
        stream: false,
        tools: inferEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      finishReason = chatCompletion.choices?.[0]?.finish_reason;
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
    console.log("[Infer] Error during chat completion:", error?.message);
    endResolve();
    endCallback();
    return promise;
  }
  if (endIfCancelled()) return promise;
  if (!inferEnableTools || !canCallTools) {
    functionCalls = [];
    hasInvalidToolIndex = false;
  }
  // A truncated or filtered response can still hold tool calls that parse as
  // valid JSON. Without a confirmed completion, no device action runs.
  if (
    hasInvalidToolIndex ||
    (!isEmpty(functionCalls) &&
      (finishReason !== "tool_calls" ||
        functionCalls.some((call) => !call?.id || !call.function?.name)))
  ) {
    console.error(
      `[Infer] Tool calls were incomplete or not confirmed (finish_reason: ${finishReason}). No tools were run.`,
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
          console.error(`[Infer] Missing arguments for function ${name}`);
          return [id, `Error: no arguments were sent for ${name}. The tool was not run.`];
        }
        let args: Record<string, any>;
        try {
          args = JSON.parse(argString);
        } catch (err: any) {
          // Never run a tool on malformed arguments: report it to the model.
          console.error(
            `[Infer] Error parsing arguments for function ${name}:`,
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
                  `[Infer] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[Infer] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[Infer] call results: ", formatToolResultsForLog(results, functionCalls));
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
      console.log("[Infer] A newer turn started; dropping this tool exchange.");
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
        // Stop speaking once the turn is interrupted or replaced.
        partialCallback: (text: string) => {
          if (!signal?.aborted && !isStale()) partialCallback(text);
        },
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
  if (!infer) {
    console.error("[Infer] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await infer.chat.completions
    .create({
      model: inferModel,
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
      console.log("[Infer] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[Infer] summary:", summary);
    return summary;
  } else {
    console.log("[Infer] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
