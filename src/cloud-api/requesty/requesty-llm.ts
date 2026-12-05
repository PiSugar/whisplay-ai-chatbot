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

let requestyModelContextCache: Record<string, number> | null = null;

const resolveRequestyContextWindow = async (): Promise<number | undefined> => {
  if (!requestyModelContextCache) {
    requestyModelContextCache = {};
    // Managed policy ids (e.g. gpt-5.4) and vendor/model ids live in separate public lists.
    for (const url of [
      "https://router.requesty.ai/v1/models/managed",
      "https://router.requesty.ai/v1/models",
    ]) {
      try {
        const response = await proxyFetch(url, {
          signal: AbortSignal.timeout(10_000),
        } as any);
        const payload = await response.json();
        for (const modelInfo of payload?.data || []) {
          const contextLength = Number(modelInfo?.context_window);
          if (modelInfo?.id && Number.isFinite(contextLength) && contextLength > 0) {
            requestyModelContextCache[modelInfo.id] = contextLength;
          }
        }
      } catch (error: any) {
        console.log(`[Requesty] Could not load ${url}:`, error.message);
      }
    }
  }
  return requestyModelContextCache[requestyModel];
};

const buildImageDataUrl = (imagePath: string): string => {
  const mimeType = getImageMimeType(imagePath) || "image/jpeg";
  const base64 = fs.readFileSync(imagePath).toString("base64");
  return `data:${mimeType};base64,${base64}`;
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

const resetChatHistory = (): void => {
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
  if (!requesty) {
    console.error("[Requesty] API key is not set.");
    endCallback();
    return;
  }
  if (shouldResetChatHistory()) {
    resetChatHistory();
  }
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
    requestyMaxMessagesLength > 0 &&
    messages.length > requestyMaxMessagesLength + 1
  ) {
    const firstSystemMessage = messages[0];
    const restMessages = messages.slice(1);
    const trimmed = restMessages.slice(-requestyMaxMessagesLength);
    messages.length = 0;
    messages.push(firstSystemMessage, ...trimmed);
  }
  await compactMessagesForContextWindow({
    provider: "requesty",
    model: requestyModel,
    messages,
    tools: requestyEnableTools && canCallTools ? llmTools : undefined,
    contextWindowResolver: resolveRequestyContextWindow,
    invokeFunctionCallback,
  });

  const lastUserMessage = [...inputMessages]
    .reverse()
    .find((msg) => msg.role === "user");
  const capturedImagePath =
    useCapturedImageInChat && lastUserMessage && hasPendingCapturedImgForChat()
      ? consumePendingCapturedImgForChat()
      : "";
  const multimodalLastUserContent = capturedImagePath
    ? [
        {
          type: "text",
          text: lastUserMessage?.content || "",
        },
        {
          type: "image_url",
          image_url: {
            url: buildImageDataUrl(capturedImagePath),
          },
        },
      ]
    : [
        {
          type: "text",
          text: lastUserMessage?.content || "",
        },
      ];

  const lastUserMessageIndex = messages
    .map((msg, index) => ({ msg, index }))
    .filter(({ msg }) => msg.role === "user")
    .map(({ index }) => index)
    .pop();

  const requestMessages = messages.map((msg, index) => {
    if (
      capturedImagePath &&
      msg.role === "user" &&
      lastUserMessageIndex !== undefined &&
      index === lastUserMessageIndex
    ) {
      return {
        role: "user",
        content: multimodalLastUserContent,
      };
    }
    return {
      role: msg.role,
      content: msg.content,
      ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
      ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
    };
  });

  let answer = "";
  let functionCalls: FunctionCall[] = [];
  if (requestyUseStream) {
    const chatCompletion = await requesty.chat.completions
      .create({
        model: requestyModel,
        messages: requestMessages as any,
        stream: true,
        tools: requestyEnableTools && canCallTools ? llmTools : undefined,
      })
      .catch((error) => {
        console.log(
          "[Requesty] Error during chat completion request:",
          error.message,
        );
        endResolve();
        endCallback();
        return [];
      });
    let partialAnswer = "";
    const functionCallsPackages: any[] = [];
    for await (const chunk of chatCompletion) {
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        partialCallback(delta.content);
        partialAnswer += delta.content;
      }
      if (delta.tool_calls) {
        functionCallsPackages.push(...delta.tool_calls);
      }
    }
    answer = partialAnswer;
    functionCalls = combineFunction(functionCallsPackages);
  } else {
    const chatCompletion = await requesty.chat.completions
      .create({
        model: requestyModel,
        messages: requestMessages as any,
        stream: false,
        tools: requestyEnableTools && canCallTools ? llmTools : undefined,
      })
      .catch((error) => {
        console.log(
          "[Requesty] Error during chat completion request:",
          error.message,
        );
        endResolve();
        endCallback();
        return null;
      });
    if (
      chatCompletion &&
      chatCompletion.choices &&
      chatCompletion.choices.length > 0
    ) {
      const msg = chatCompletion.choices[0].message;
      answer = msg?.content || "";
      partialCallback(answer);
      functionCalls = combineFunction((msg?.tool_calls as any) || []);
    }
  }
  if (!requestyEnableTools || !canCallTools) functionCalls = [];
  messages.push({
    role: "assistant",
    content: answer,
    tool_calls: isEmpty(functionCalls) ? undefined : functionCalls,
  });
  if (!isEmpty(functionCalls)) {
    const results = await Promise.all(
      functionCalls.map(async (call: FunctionCall) => {
        const {
          function: { arguments: argString, name },
          id,
        } = call;
        let args: Record<string, any> = {};
        try {
          args = JSON.parse(argString || "{}");
        } catch {
          console.error(
            `[Requesty] Error parsing arguments for function ${name}:`,
            argString,
          );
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

    const describeMessage = newMessages.find((msg) =>
      msg.content.startsWith(ToolReturnTag.Response),
    );
    const responseContent = extractToolResponse(
      describeMessage?.content || "",
    );
    if (responseContent) {
      newMessages.push({ role: "assistant", content: responseContent });
      await stimulateStreamResponse({
        content: responseContent,
        partialCallback,
        endResolve,
        endCallback,
      });
      return;
    }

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
    );
    return;
  } else {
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
