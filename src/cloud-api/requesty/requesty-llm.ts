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

const requestyApiKey = process.env.REQUESTY_API_KEY || "";
const requestyModel =
  process.env.REQUESTY_LLM_MODEL || "openai/gpt-4o";
const requestyEnableTools =
  (process.env.REQUESTY_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const requestyUseStream =
  (process.env.REQUESTY_USE_STREAM || "true").toLowerCase() === "true";
const requestyMaxMessagesLength = parseInt(
  process.env.REQUESTY_MAX_MESSAGES_LENGTH || "0",
  10,
);

const requestyOptions: ClientOptions = {
  apiKey: requestyApiKey,
  baseURL: "https://router.requesty.ai/v1",
  fetch: proxyFetch as any,
};

const requesty = requestyApiKey
  ? new OpenAI(requestyOptions)
  : null;

const resolveRequestyContextWindow = async (): Promise<number | undefined> => {
  // Managed policy IDs and vendor/model IDs live in separate catalogs.
  let limit: number | undefined;
  for (const url of [
    "https://router.requesty.ai/v1/models/managed",
    "https://router.requesty.ai/v1/models",
  ]) {
    try {
      const models = await fetchModelCatalog(url);
      const model = models.find(item => item?.id === requestyModel);
      const length = Number(model?.context_window);
      if (Number.isFinite(length) && length > 0) limit = length;
    } catch (error: any) {
      console.log(`[Requesty] Could not load ${url}:`, error.message);
    }
  }
  return limit;
};

const chatHistoryFileName = `requesty_chat_history_${moment().format(
  "YYYY-MM-DD_HH-mm-ss",
)}.json`;

const messages: Message[] = [
  {
    role: "system",
    content: systemPrompt,
  },
];

// Bumped when a new turn starts or history is reset. A tool round that finishes
// after that must not write into the history the newer turn now owns.
let historySeq = 0;

const resetChatHistory = (): void => {
  historySeq++;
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
  // Aborted when the user interrupts this turn or a newer question replaces it.
  const signal = chatTurn.getStore();
  const requestOptions = signal ? { signal } : undefined;
  if (!requesty) {
    console.error("[Requesty] API key is not set.");
    endCallback();
    return;
  }
  if (toolCallRounds === 0 && shouldResetChatHistory()) {
    resetChatHistory();
  }
  if (toolCallRounds === 0) historySeq++;
  const seq = historySeq;
  // True once this turn was interrupted, or a newer turn or a history reset
  // replaced it. Nothing may be requested, shown or stored for it after that.
  const isStale = () => Boolean(signal?.aborted) || seq !== historySeq;
  updateLastMessageTime();
  let endResolve: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    endResolve = resolve;
  }).finally(() => {
    fs.writeFileSync(
      path.join(chatHistoryDir, chatHistoryFileName),
      JSON.stringify(messages, null, 2),
    );
  });
  messages.push(...inputMessages);
  // Trim messages to max length (keep first system prompt + last N messages)
  if (
    toolCallRounds === 0 &&
    requestyMaxMessagesLength > 0 &&
    messages.length > requestyMaxMessagesLength + 1
  ) {
    let start = messages.length - requestyMaxMessagesLength;
    // Include the initiating assistant call and all its parallel tool results.
    while (start > 1 && messages[start].role === "tool") {
      start--;
    }
    messages.splice(1, start - 1);
  }
  await compactMessagesForContextWindow({
    provider: "requesty",
    model: requestyModel,
    messages,
    tools: requestyEnableTools && canCallTools ? llmTools : undefined,
    contextWindowResolver: resolveRequestyContextWindow,
    invokeFunctionCallback,
  });
  // Stop before the photo is taken: it may already belong to the next question.
  if (isStale()) {
    endResolve();
    endCallback();
    return promise;
  }

  if (toolCallRounds === 0 && useCapturedImageInChat) {
    turnPhoto = captureTurnPhoto(inputMessages);
  }
  const requestMessages = messagesWithTurnPhoto(messages, turnPhoto);

  let answer = "";
  let functionCalls: FunctionCall[] = [];
  try {
    if (requestyUseStream) {
      const chatCompletion = await requesty.chat.completions.create({
        model: requestyModel,
        messages: requestMessages as any,
        stream: true,
        tools: requestyEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const functionCallsPackages: any[] = [];
      for await (const chunk of chatCompletion) {
        if (isStale()) break;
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
      const chatCompletion = await requesty.chat.completions.create({
        model: requestyModel,
        messages: requestMessages as any,
        stream: false,
        tools: requestyEnableTools && canCallTools ? llmTools : undefined,
      }, requestOptions);
      const msg = chatCompletion.choices?.[0]?.message;
      if (msg) {
        answer = msg.content || "";
        if (!isStale()) partialCallback(answer);
        // Complete tool calls have no streaming fragment index.
        functionCalls = ((msg.tool_calls as any[]) || []).map(
          (call: any, i: number) => ({ ...call, index: call.index ?? i }),
        );
      }
    }
  } catch (error: any) {
    if (!signal?.aborted) {
      console.log("[Requesty] Error during chat completion:", error?.message);
    }
    endResolve();
    endCallback();
    return promise;
  }
  // An interrupted or replaced turn must not run tools, start another round or
  // write its reply into the history.
  if (isStale()) {
    endResolve();
    endCallback();
    return promise;
  }
  if (!requestyEnableTools || !canCallTools) functionCalls = [];
  // The tool call enters history together with its results, never before: a
  // slow tool would otherwise leave an unpaired call in front of the next turn.
  const assistantMessage: Message = {
    role: "assistant",
    content: answer,
    tool_calls: isEmpty(functionCalls) ? undefined : functionCalls,
  };
  if (!isEmpty(functionCalls)) {
    const results = await Promise.all(
      functionCalls.map(async (call: FunctionCall) => {
        const {
          function: { arguments: argString, name },
          id,
        } = call;
        let args: Record<string, any>;
        try {
          args = JSON.parse(argString);
        } catch {
          console.error(
            `[Requesty] Error parsing arguments for function ${name}:`,
            argString,
          );
          return [id, `Invalid JSON arguments for ${name}. The tool was not run.`];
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
                  `[Requesty] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[Requesty] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[Requesty] call results: ", formatToolResultsForLog(results, functionCalls));
    const newMessages: Message[] = results.map(([id, result]: any) => ({
      role: "tool",
      content: result as string,
      tool_call_id: id as string,
    }));

    if (seq !== historySeq) {
      // A newer turn or a history reset took over while the tools ran.
      endResolve();
      endCallback();
      return promise;
    }
    if (signal?.aborted) {
      // Keep the tool call paired with its results for the next turn.
      messages.push(assistantMessage, ...newMessages);
      endResolve();
      endCallback();
      return promise;
    }

    const describeMessage = newMessages.find((msg) =>
      msg.content.startsWith(ToolReturnTag.Response),
    );
    const responseContent = extractToolResponse(
      describeMessage?.content || "",
    );
    if (responseContent) {
      newMessages.push({ role: "assistant", content: responseContent });
      // Keep the tool call, its results and the final reply together in history.
      messages.push(assistantMessage, ...newMessages);
      await stimulateStreamResponse({
        content: responseContent,
        partialCallback,
        endResolve,
        endCallback,
        shouldStop: isStale,
      });
      return;
    }

    messages.push(assistantMessage);
    await chatWithLLMStream(
      newMessages,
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
  } else {
    messages.push(assistantMessage);
    endResolve();
    endCallback();
  }
  return promise;
};

const summaryTextWithLLM: SummaryTextWithLLMFunction = async (
  text: string,
  promptPrefix: string,
): Promise<string> => {
  if (!requesty) {
    console.error("[Requesty] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await requesty.chat.completions
    .create({
      model: requestyModel,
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
      console.log("[Requesty] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[Requesty] summary:", summary);
    return summary;
  } else {
    console.log("[Requesty] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
