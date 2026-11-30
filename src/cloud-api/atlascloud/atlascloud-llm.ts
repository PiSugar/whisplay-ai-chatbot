import dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import { isEmpty } from "lodash";
import moment from "moment";
import { OpenAI, ClientOptions } from "openai";
import {
  shouldResetChatHistory,
  systemPrompt,
  updateLastMessageTime,
} from "../../config/llm-config";
import { FunctionCall, Message, ToolReturnTag } from "../../type";
import { combineFunction, formatToolResultsForLog } from "../../utils";
import { llmFuncMap, llmTools } from "../../config/llm-tools";
import { SummaryTextWithLLMFunction } from "../interface";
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

const atlascloudApiKey = process.env.ATLASCLOUD_API_KEY || "";
const atlascloudModel =
  process.env.ATLASCLOUD_LLM_MODEL || "deepseek-ai/deepseek-v4-flash";
const atlascloudEnableTools =
  (process.env.ATLASCLOUD_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const atlascloudUseStream =
  (process.env.ATLASCLOUD_USE_STREAM || "true").toLowerCase() === "true";
const atlascloudMaxMessagesLength = parseInt(
  process.env.ATLASCLOUD_MAX_MESSAGES_LENGTH || "0",
  10,
);

const atlascloudOptions: ClientOptions = {
  apiKey: atlascloudApiKey,
  baseURL: "https://api.atlascloud.ai/v1",
  fetch: proxyFetch as any,
};

const atlascloud = atlascloudApiKey
  ? new OpenAI(atlascloudOptions)
  : null;

let atlascloudModelContextCache: Record<string, number> | null = null;

const resolveAtlasCloudContextWindow = async (): Promise<number | undefined> => {
  if (!atlascloudModelContextCache) {
    const response = await proxyFetch("https://api.atlascloud.ai/v1/models", {
      headers: atlascloudApiKey
        ? { Authorization: `Bearer ${atlascloudApiKey}` }
        : undefined,
    } as any);
    const payload = await response.json();
    atlascloudModelContextCache = {};
    for (const modelInfo of payload?.data || []) {
      const contextLength = Number(
        modelInfo?.context_length ??
          modelInfo?.input_modalities?.[0]?.supported_inputs?.max_context_length
            ?.value,
      );
      if (modelInfo?.id && Number.isFinite(contextLength) && contextLength > 0) {
        atlascloudModelContextCache[modelInfo.id] = contextLength;
      }
    }
  }
  return atlascloudModelContextCache[atlascloudModel];
};

const buildImageDataUrl = (imagePath: string): string => {
  const mimeType = getImageMimeType(imagePath) || "image/jpeg";
  const base64 = fs.readFileSync(imagePath).toString("base64");
  return `data:${mimeType};base64,${base64}`;
};

const chatHistoryFileName = `atlascloud_chat_history_${moment().format(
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

/**
 * Keep the last `maxLength` messages, but never start in the middle of a tool
 * exchange: an assistant message with tool_calls and its `tool` results stay
 * together (the window grows backwards to include the requesting assistant).
 */
const trimMessagesKeepingToolExchanges = (
  history: Message[],
  maxLength: number,
): Message[] => {
  let start = Math.max(0, history.length - maxLength);
  while (start > 0 && history[start]?.role === "tool") {
    start--;
  }
  // Also keep the user message that triggered the tool call, so a tool
  // follow-up (and a photo attached to that turn) still has its prompt.
  if (
    start > 0 &&
    history[start]?.role === "assistant" &&
    history[start]?.tool_calls?.length &&
    history[start - 1]?.role === "user"
  ) {
    start--;
  }
  return history.slice(start);
};

const chatWithLLMStream = async (
  inputMessages: Message[] = [],
  partialCallback: (partial: string) => void,
  endCallback: () => void,
  partialThinkingCallback?: (partialThinking: string) => void,
  invokeFunctionCallback?: (functionName: string, result?: string) => void,
  // Internal: photo captured for this turn, re-attached to tool follow-ups.
  turnImagePath: string = "",
): Promise<void> => {
  if (!atlascloud) {
    console.error("[Atlas Cloud] API key is not set.");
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
    atlascloudMaxMessagesLength > 0 &&
    messages.length > atlascloudMaxMessagesLength + 1
  ) {
    const firstSystemMessage = messages[0];
    const restMessages = messages.slice(1);
    const trimmed = trimMessagesKeepingToolExchanges(
      restMessages,
      atlascloudMaxMessagesLength,
    );
    messages.length = 0;
    messages.push(firstSystemMessage, ...trimmed);
  }
  await compactMessagesForContextWindow({
    provider: "atlascloud",
    model: atlascloudModel,
    messages,
    tools: atlascloudEnableTools ? llmTools : undefined,
    contextWindowResolver: resolveAtlasCloudContextWindow,
    invokeFunctionCallback,
  });

  const lastUserMessage = [...inputMessages]
    .reverse()
    .find((msg) => msg.role === "user");
  const capturedImagePath =
    turnImagePath ||
    (useCapturedImageInChat && lastUserMessage && hasPendingCapturedImgForChat()
      ? consumePendingCapturedImgForChat()
      : "");
  const lastUserMessageIndex = messages
    .map((msg, index) => ({ msg, index }))
    .filter(({ msg }) => msg.role === "user")
    .map(({ index }) => index)
    .pop();
  // On a tool follow-up inputMessages has no user message; use the turn's
  // user message already in history.
  const turnUserText =
    lastUserMessage?.content ??
    (lastUserMessageIndex !== undefined
      ? messages[lastUserMessageIndex].content
      : "");
  const multimodalLastUserContent = capturedImagePath
    ? [
        {
          type: "text",
          text: turnUserText || "",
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
          text: turnUserText || "",
        },
      ];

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
  if (atlascloudUseStream) {
    const chatCompletion = await atlascloud.chat.completions
      .create({
        model: atlascloudModel,
        messages: requestMessages as any,
        stream: true,
        tools: atlascloudEnableTools ? llmTools : undefined,
      })
      .catch((error) => {
        console.log(
          "[Atlas Cloud] Error during chat completion request:",
          error.message,
        );
        endResolve();
        endCallback();
        return [];
      });
    let partialAnswer = "";
    const functionCallsPackages: any[] = [];
    for await (const chunk of chatCompletion) {
      // Atlas Cloud may send chunks with an empty choices array (e.g. usage)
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
    const chatCompletion = await atlascloud.chat.completions
      .create({
        model: atlascloudModel,
        messages: requestMessages as any,
        stream: false,
        tools: atlascloudEnableTools ? llmTools : undefined,
      })
      .catch((error) => {
        console.log(
          "[Atlas Cloud] Error during chat completion request:",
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
      // A complete response carries whole tool calls without a streaming
      // `index`; use them directly (the fragment combiner would drop them).
      functionCalls = ((msg?.tool_calls as any[]) || []).map(
        (call: any, i: number) => ({ ...call, index: call.index ?? i }),
      );
    }
  }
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
            `[Atlas Cloud] Error parsing arguments for function ${name}:`,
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
                  `[Atlas Cloud] Error executing function ${name}:`,
                  err,
                );
                return `Error executing function ${name}: ${err.message}`;
              }),
          ];
        } else {
          console.error(`[Atlas Cloud] Function ${name} not found`);
          return [id, `Function ${name} not found`];
        }
      }),
    );

    console.log("[Atlas Cloud] call results: ", formatToolResultsForLog(results, functionCalls));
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
      // Keep the tool call, its results and the final reply together in history.
      messages.push(...newMessages);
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
      capturedImagePath,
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
  if (!atlascloud) {
    console.error("[Atlas Cloud] API key is not set. Using original text.");
    return text;
  }
  const chatCompletion = await atlascloud.chat.completions
    .create({
      model: atlascloudModel,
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
      console.log("[Atlas Cloud] Error during summary request:", error.message);
      return null;
    });
  if (!chatCompletion) {
    return text;
  }
  if (chatCompletion.choices && chatCompletion.choices.length > 0) {
    const summary = chatCompletion.choices[0].message?.content || "";
    console.log("[Atlas Cloud] summary:", summary);
    return summary;
  } else {
    console.log("[Atlas Cloud] No summary returned. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
