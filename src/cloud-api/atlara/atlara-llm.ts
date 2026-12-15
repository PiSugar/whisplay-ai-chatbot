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
import {
  consumePendingCapturedImgForChat,
  hasPendingCapturedImgForChat,
  getImageMimeType,
} from "../../utils/image";
import { proxyFetch } from "../proxy-fetch";
import {
  extractToolResponse,
  stimulateStreamResponse,
} from "../../config/common";
import { compactMessagesForContextWindow } from "../context-window";
import { chatTurn } from "../chat-turn";

dotenv.config();

const atlaraApiKey = process.env.ATLARA_API_KEY || "";
const atlaraModel =
  process.env.ATLARA_LLM_MODEL || "DeepSeek-V4.1-Flash";
const atlaraEnableTools =
  (process.env.ATLARA_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const atlaraUseStream =
  (process.env.ATLARA_USE_STREAM || "true").toLowerCase() === "true";
const atlaraMaxMessagesLength = parseInt(
  process.env.ATLARA_MAX_MESSAGES_LENGTH || "0",
  10,
);

const atlaraOptions: ClientOptions = {
  apiKey: atlaraApiKey,
  baseURL: "https://api.atlara.ai/v1",
  fetch: proxyFetch as any,
};

const atlara = atlaraApiKey
  ? new OpenAI(atlaraOptions)
  : null;

let atlaraModelContextCache: Record<string, number> | null = null;

const resolveAtlaraContextWindow = async (): Promise<number | undefined> => {
  if (!atlaraModelContextCache) {
    atlaraModelContextCache = {};
    // The public catalogue needs no key; /v1/models does.
    const url = "https://api.atlara.ai/v1/model-catalogue";
    try {
      const response = await proxyFetch(url, {
        signal: AbortSignal.timeout(10_000),
      } as any);
      const payload = await response.json();
      for (const modelInfo of payload?.data || []) {
        const contextLength = Number(modelInfo?.context_window);
        if (modelInfo?.model_id && Number.isFinite(contextLength) && contextLength > 0) {
          atlaraModelContextCache[modelInfo.model_id] = contextLength;
        }
      }
    } catch (error: any) {
      console.log(`[Atlara] Could not load ${url}:`, error.message);
    }
  }
  return atlaraModelContextCache[atlaraModel];
};

const buildImageDataUrl = (imagePath: string): string => {
  const mimeType = getImageMimeType(imagePath) || "image/jpeg";
  const base64 = fs.readFileSync(imagePath).toString("base64");
  return `data:${mimeType};base64,${base64}`;
};

const chatHistoryFileName = `atlara_chat_history_${moment().format(
  "YYYY-MM-DD_HH-mm-ss",
)}.json`;

const messages: Message[] = [
  {
    role: "system",
    content: systemPrompt,
  },
];

// The photo captured for the current turn, re-sent with every request of that
// turn (tool follow-ups included) so the model can still see it.
let turnImage: { message: Message; dataUrl: string } | null = null;
// The first message of the current prompt. Trimming to ATLARA_MAX_MESSAGES_LENGTH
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
  turnImage = null;
  turnStart = null;
  messages.length = 0;
  messages.push({
    role: "system",
    content: systemPrompt,
  });
};

const chatWithLLMStream: ChatWithLLMStreamFunction = async (
  inputMessages: Message[] = [],
  partialCallback: (partial: string) => void,
  endCallback: () => void,
  partialThinkingCallback?: (partialThinking: string) => void,
  invokeFunctionCallback?: (functionName: string, result?: string) => void,
  toolCallRounds = 0,
): Promise<void> => {
  const canCallTools = toolCallRounds < maxToolRounds;
  if (!atlara) {
    console.error("[Atlara] API key is not set.");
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
    atlaraMaxMessagesLength > 0 &&
    messages.length > atlaraMaxMessagesLength + 1
  ) {
    let start = messages.length - atlaraMaxMessagesLength;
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
    provider: "atlara",
    model: atlaraModel,
    messages,
    tools: atlaraEnableTools && canCallTools ? llmTools : undefined,
    contextWindowResolver: resolveAtlaraContextWindow,
    invokeFunctionCallback,
  });

  if (isNewTurn) {
    const lastUserMessage = [...inputMessages]
      .reverse()
      .find((msg) => msg.role === "user");
    const capturedImagePath =
      useCapturedImageInChat && lastUserMessage && hasPendingCapturedImgForChat()
        ? consumePendingCapturedImgForChat()
        : "";
    turnImage =
      capturedImagePath && lastUserMessage
        ? { message: lastUserMessage, dataUrl: buildImageDataUrl(capturedImagePath) }
        : null;
  }

  const requestMessages = messages.map((msg) => {
    if (turnImage && msg === turnImage.message) {
      return {
        role: "user",
        content: [
          { type: "text", text: msg.content || "" },
          { type: "image_url", image_url: { url: turnImage.dataUrl } },
        ],
      };
    }
    return {
      role: msg.role,
      content: msg.content,
      ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
      ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
    };
  });

  // A cancelled or replaced turn ends here: nothing more is recorded, run or
  // requested.
  const endIfCancelled = (): boolean => {
    if (!signal?.aborted && !isStale()) return false;
    console.log("[Atlara] Turn cancelled; skipping the rest of it.");
    endResolve();
    endCallback();
    return true;
  };
  if (endIfCancelled()) return promise;

  const requestOptions = signal ? { signal } : undefined;
  let answer = "";
  let functionCalls: FunctionCall[] = [];
  try {
    if (atlaraUseStream) {
      const chatCompletion = await atlara.chat.completions.create({
        model: atlaraModel,
        messages: requestMessages as any,
        stream: true,
        tools: atlaraEnableTools && canCallTools ? llmTools : undefined,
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
      const chatCompletion = await atlara.chat.completions.create({
        model: atlaraModel,
        messages: requestMessages as any,
        stream: false,
        tools: atlaraEnableTools && canCallTools ? llmTools : undefined,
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
    console.log("[Atlara] Error during chat completion:", error?.message);
    endResolve();
    endCallback();
    return promise;
  }
  if (endIfCancelled()) return promise;
  if (!atlaraEnableTools || !canCallTools) functionCalls = [];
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
            `[Atlara] Error parsing arguments for function ${name}:`,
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
                  `[Atlara] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[Atlara] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[Atlara] call results: ", formatToolResultsForLog(results, functionCalls));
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
      console.log("[Atlara] A newer turn started; dropping this tool exchange.");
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
  if (!atlara) {
    console.error("[Atlara] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await atlara.chat.completions
    .create({
      model: atlaraModel,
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
      console.log("[Atlara] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[Atlara] summary:", summary);
    return summary;
  } else {
    console.log("[Atlara] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
