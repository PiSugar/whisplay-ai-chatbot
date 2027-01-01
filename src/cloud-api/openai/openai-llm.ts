import dotenv from "dotenv";
import type { OpenAI } from "openai";
import * as fs from "fs";
import * as path from "path";
import { isEmpty } from "lodash";
import moment from "moment";
import {
  maxToolRounds,
  shouldResetChatHistory,
  systemPrompt,
  updateLastMessageTime,
} from "../../config/llm-config";
import { FunctionCall, Message } from "../../type";
import { combineFunction, formatToolResultsForLog } from "../../utils";
import { chatToolOptions } from "./models";
import { openai, openaiLLMModel } from "./openai";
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
import { compactMessagesForContextWindow } from "../context-window";
import { chatTurn } from "../chat-turn";

dotenv.config();
// OpenAI LLM
const openaiEnableTools =
  (process.env.OPENAI_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useCapturedImageInChat =
  (process.env.USE_CAPTURED_IMAGE_IN_CHAT || "false").toLowerCase() === "true";
const openaiUseStream =
  (process.env.OPENAI_USE_STREAM || "true").toLowerCase() === "true";
const openaiUseImagePath =
  (process.env.OPENAI_USE_IMAGE_PATH || "false").toLowerCase() === "true";
const configuredOpenaiApiMode = (
  process.env.OPENAI_API_MODE || "auto"
).toLowerCase();
const openaiBaseUrl = process.env.OPENAI_API_BASE_URL;
const isOfficialOpenaiEndpoint = (() => {
  if (!openaiBaseUrl) return true;
  try {
    return new URL(openaiBaseUrl).hostname === "api.openai.com";
  } catch {
    return false;
  }
})();
const openaiApiMode =
  configuredOpenaiApiMode === "responses" ||
  configuredOpenaiApiMode === "chat-completions"
    ? configuredOpenaiApiMode
    : isOfficialOpenaiEndpoint
      ? "responses"
      : "chat-completions";
const openaiMaxMessagesLength = parseInt(
  process.env.OPENAI_MAX_MESSAGES_LENGTH || "0",
  10,
);

const emptyObjectParameters = {
  type: "object",
  properties: {},
};

const normalizeToolParameters = (parameters: any) => {
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) {
    return emptyObjectParameters;
  }
  return {
    ...parameters,
    type: parameters.type || "object",
    properties: parameters.properties || {},
  };
};

const openaiTools = llmTools.map((tool) => ({
  ...tool,
  function: {
    ...tool.function,
    parameters: normalizeToolParameters(tool.function.parameters),
  },
}));

const openaiResponseTools = openaiTools.map((tool) => ({
  type: "function" as const,
  name: tool.function.name,
  description: tool.function.description,
  parameters: tool.function.parameters,
  strict: false,
}));

if (!["auto", "responses", "chat-completions"].includes(configuredOpenaiApiMode)) {
  console.warn(
    `[OpenAI] Unknown OPENAI_API_MODE=${configuredOpenaiApiMode}; using ${openaiApiMode}.`,
  );
}
console.log(`[OpenAI] model=${openaiLLMModel} api_mode=${openaiApiMode}`);

const buildImageDataUrl = (imagePath: string): string => {
  const mimeType = getImageMimeType(imagePath) || "image/jpeg";
  const base64 = fs.readFileSync(imagePath).toString("base64");
  return `data:${mimeType};base64,${base64}`;
};

const buildResponsesInput = (
  sourceMessages: Message[],
  capturedImagePath: string,
  openaiUseImagePath: boolean,
  lastUserMessageIndex: number | undefined,
): any[] => {
  const input: any[] = [];

  sourceMessages.forEach((message, index) => {
    if (message.role === "tool") {
      if (message.tool_call_id) {
        input.push({
          type: "function_call_output",
          call_id: message.tool_call_id,
          output: message.content,
        });
      }
      return;
    }

    if (message.content) {
      const isCapturedImageMessage =
        capturedImagePath &&
        message.role === "user" &&
        lastUserMessageIndex !== undefined &&
        index === lastUserMessageIndex;
      input.push({
        type: "message",
        role: message.role,
        content: isCapturedImageMessage
          ? [
              { type: "input_text", text: message.content },
              {
                type: "input_image",
                image_url: openaiUseImagePath
                  ? capturedImagePath
                  : buildImageDataUrl(capturedImagePath),
              },
            ]
          : message.content,
      });
    }

    message.tool_calls?.forEach((call) => {
      if (!call.id || !call.function.name) return;
      input.push({
        type: "function_call",
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments || "{}",
      });
    });
  });

  return input;
};

const responseFunctionCall = (item: any, index: number): FunctionCall => ({
  id: item.call_id,
  index,
  type: "function",
  function: {
    name: item.name,
    arguments: item.arguments || "{}",
  },
});

const describeOpenaiError = (error: any): string => {
  const details = [
    error?.message || String(error),
    error?.status ? `status=${error.status}` : "",
    error?.code ? `code=${error.code}` : "",
    error?.param ? `param=${error.param}` : "",
  ].filter(Boolean);
  return details.join("; ");
};

type ChatProviderOptions = {
  client: OpenAI | null;
  model: string;
  provider: string;
  apiMode?: "responses" | "chat-completions";
  includeTools?: boolean;
  stream?: boolean;
  attachImages?: boolean;
  useImagePath?: boolean;
  rememberImages?: boolean | "turn";
  maxMessages?: number;
  contextWindow?: number;
  contextWindowResolver?: () => Promise<number | undefined>;
  isolatedTurns?: boolean;
};

/** Share OpenAI-compatible chat, tools, and history with local providers. */
export function createOpenaiChatProvider({
  client,
  model,
  provider,
  apiMode = "chat-completions",
  includeTools = true,
  stream = true,
  attachImages = false,
  useImagePath = false,
  rememberImages = false,
  maxMessages = 0,
  contextWindow,
  contextWindowResolver,
  isolatedTurns = false,
}: ChatProviderOptions) {
  const chatHistoryFileName = `${provider}_chat_history_${moment().format(
    "YYYY-MM-DD_HH-mm-ss",
  )}.json`;

  let history: Message[] = [{ role: "system", content: systemPrompt }];
  let photo: { message: Message; path: string } | undefined;

  const resetChatHistory = (): void => {
    photo = undefined;
    history.length = 0;
    history.push({ role: "system", content: systemPrompt });
  };

  const chatWithLLMStreamInternal = async (
    inputMessages: Message[] = [],
    partialCallback: (partial: string) => void,
    endCallback: () => void,
    partialThinkingCallback?: (partialThinking: string) => void,
    invokeFunctionCallback?: (functionName: string, result?: string) => void,
    toolCallRounds = 0,
    previousResponseId?: string,
    turnMessages?: Message[],
  ): Promise<void> => {
    const canCallTools = includeTools && toolCallRounds < maxToolRounds;
    if (!client) {
      throw new Error("OpenAI API key is not set.");
    }
    if (!isolatedTurns && toolCallRounds === 0) {
      if (shouldResetChatHistory()) resetChatHistory();
      updateLastMessageTime();
    }
    const signal = isolatedTurns ? chatTurn.getStore() : undefined;
    signal?.throwIfAborted();
    const messages = turnMessages ?? (isolatedTurns ? [...history] : history);
    const requestOptions = signal ? { signal } : undefined;
    let endResolve: () => void = () => {};
    const promise = !isolatedTurns ? new Promise<void>((resolve) => {
      endResolve = resolve;
    }).finally(() => {
      fs.writeFileSync(
        path.join(chatHistoryDir, chatHistoryFileName),
        JSON.stringify(messages, null, 2),
      );
    }) : undefined;
    messages.push(...inputMessages);
    // Trim messages to MAX_MESSAGES_LENGTH (keep first system prompt + last N messages)
    if (toolCallRounds === 0 && maxMessages > 0 && messages.length > maxMessages + 1) {
      const firstSystemMessage = messages[0];
      const restMessages = messages.slice(1);
      const trimmed = restMessages.slice(-maxMessages);
      messages.length = 0;
      messages.push(firstSystemMessage, ...trimmed);
    }
    await compactMessagesForContextWindow({
      provider,
      contextWindowResolver: contextWindowResolver ?? (contextWindow ? async () => contextWindow : undefined),
      model,
      messages,
      tools: canCallTools ? openaiTools : undefined,
      invokeFunctionCallback,
    });
    const lastUserMessage = [...inputMessages]
      .reverse()
      .find((msg) => msg.role === "user");
    const capturedImagePath =
      attachImages && lastUserMessage && hasPendingCapturedImgForChat()
        ? consumePendingCapturedImgForChat()
        : "";
    const lastUserMessageIndex = messages.map((message) => message.role).lastIndexOf("user");
    if (rememberImages === "turn" && toolCallRounds === 0) photo = undefined;
    if (rememberImages && capturedImagePath && lastUserMessageIndex >= 0) {
      photo = { message: messages[lastUserMessageIndex], path: capturedImagePath };
    }
    const imageMessage = rememberImages ? photo?.message : messages[lastUserMessageIndex];
    const imagePath = rememberImages
      ? (photo && fs.existsSync(photo.path) ? photo.path : "")
      : capturedImagePath;

    const requestMessages = messages.map((msg) => {
      return {
        role: msg.role,
        content: imagePath && msg === imageMessage
          ? [
              { type: "text", text: rememberImages ? msg.content : lastUserMessage?.content || "" },
              {
                type: "image_url",
                image_url: { url: useImagePath ? imagePath : buildImageDataUrl(imagePath) },
              },
            ]
          : msg.content,
        ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
        ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
      };
    });
    let answer = "";
    let functionCalls: FunctionCall[] = [];
    let responseApiResponseId: string | undefined;
    try {
      if (apiMode === "responses") {
        const responseInput = buildResponsesInput(
          previousResponseId ? inputMessages : messages,
          capturedImagePath,
          useImagePath,
          previousResponseId ? undefined : lastUserMessageIndex,
        );
        if (stream) {
          const responseStream = await client.responses.create({
            model,
            input: responseInput,
            previous_response_id: previousResponseId,
            stream: true,
            tools: canCallTools ? openaiResponseTools : undefined,
          });
          for await (const event of responseStream) {
            if (event.type === "response.created") {
              responseApiResponseId = event.response.id;
            } else if (event.type === "response.output_text.delta") {
              partialCallback(event.delta);
              answer += event.delta;
            } else if (event.type === "response.reasoning_text.delta") {
              partialThinkingCallback?.(event.delta);
            } else if (
              event.type === "response.output_item.done" &&
              event.item.type === "function_call"
            ) {
              functionCalls.push(
                responseFunctionCall(event.item, functionCalls.length),
              );
            } else if (event.type === "response.completed") {
              responseApiResponseId = event.response.id;
            } else if (event.type === "error") {
              throw new Error(event.message);
            } else if (event.type === "response.failed") {
              throw new Error(
                event.response.error?.message || "OpenAI response failed.",
              );
            }
          }
        } else {
          const response = await client.responses.create({
            model,
            input: responseInput,
            previous_response_id: previousResponseId,
            stream: false,
            tools: canCallTools ? openaiResponseTools : undefined,
          });
          responseApiResponseId = response.id;
          answer = response.output_text || "";
          if (answer) partialCallback(answer);
          functionCalls = response.output
            .filter((item) => item.type === "function_call")
            .map((item, index) => responseFunctionCall(item, index));
        }
      } else if (stream) {
        const chatCompletion = await client.chat.completions.create({
          model,
          ...(canCallTools && chatToolOptions(model)),
          messages: requestMessages as any,
          stream: true,
          tools: canCallTools ? openaiTools : undefined,
        }, requestOptions);
        const functionCallsPackages: any[] = [];
        for await (const chunk of chatCompletion) {
          signal?.throwIfAborted();
          const delta = chunk.choices[0]?.delta;
          if (delta?.content) {
            partialCallback(delta.content);
            answer += delta.content;
          }
          if (
            provider === "eai182x" &&
            delta && "reasoning_content" in delta &&
            typeof delta.reasoning_content === "string"
          ) {
            partialThinkingCallback?.(delta.reasoning_content);
          }
          if (delta?.tool_calls) {
            functionCallsPackages.push(...delta.tool_calls);
          }
        }
        functionCalls = combineFunction(functionCallsPackages);
      } else {
        const chatCompletion = await client.chat.completions.create({
          model,
          ...(canCallTools && chatToolOptions(model)),
          messages: requestMessages as any,
          stream: false,
          tools: canCallTools ? openaiTools : undefined,
        }, requestOptions);
        if (chatCompletion.choices.length > 0) {
          const msg = chatCompletion.choices[0].message;
          answer = msg?.content || "";
          if (answer) partialCallback(answer);
          // Only streamed deltas have fragment indices. Complete calls arrive in order.
          functionCalls = (msg?.tool_calls ?? [])
            .filter(call => call.type === "function")
            .map((call, index) => ({ ...call, index }));
        }
      }
    } catch (error: any) {
      signal?.throwIfAborted();
      const description = describeOpenaiError(error);
      console.error(
        `[${provider}] request failed model=${model} api_mode=${apiMode}: ${description}`,
      );
      throw error;
    }
    signal?.throwIfAborted();
    const invokeTools = canCallTools && !isEmpty(functionCalls);
    if (isolatedTurns && !invokeTools && !answer.trim()) {
      throw new Error("The remote model returned no text.");
    }
    messages.push({
      role: "assistant",
      content: answer,
      tool_calls: invokeTools ? functionCalls : undefined,
    });
    if (invokeTools) {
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
            return [id, `Invalid JSON arguments for ${name}. The tool was not run.`];
          }
          if (!args || typeof args !== "object" || Array.isArray(args)) {
            return [id, `Expected a JSON object for ${name}. The tool was not run.`];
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
                  console.error(`Error executing function ${name}:`, err);
                  return `Error executing function ${name}: ${err.message}`;
                }),
            ];
          } else {
            console.error(`Function ${name} not found`);
            return [id, `Function ${name} not found`];
          }
        }),
      );

      signal?.throwIfAborted();
      if (!isolatedTurns) console.log("call results: ", formatToolResultsForLog(results, functionCalls));
      const newMessages: Message[] = results.map(([id, result]: any) => ({
        role: "tool",
        content: result as string,
        tool_call_id: id as string,
      }));

      await chatWithLLMStreamInternal(
        newMessages,
        partialCallback,
        () => {
          endResolve();
          endCallback();
        },
        partialThinkingCallback,
        invokeFunctionCallback,
        toolCallRounds + 1,
        responseApiResponseId,
        messages,
      );
      return;
    } else {
      if (isolatedTurns) history = messages;
      endResolve();
      endCallback();
    }
    return promise;
  };

  const chatWithLLMStream: ChatWithLLMStreamFunction = chatWithLLMStreamInternal;

  const summaryTextWithLLM: SummaryTextWithLLMFunction = async (
    text: string,
    promptPrefix: string,
  ): Promise<string> => {
    if (!client) {
      console.error("OpenAI API key is not set. Using original text.");
      return text;
    }
    if (apiMode === "responses") {
      const response = await client.responses
        .create({
          model,
          instructions: promptPrefix,
          input: text,
          stream: false,
        })
        .catch((error) => {
          console.log("Error during OpenAI summary request:", describeOpenaiError(error));
          return null;
        });
      if (!response) return text;
      const summary = response.output_text || "";
      console.log("OpenAI summary:", summary);
      return summary || text;
    }

    const chatCompletion = await client.chat.completions.create({
      model,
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
    }).catch((error) => {
      console.log("Error during OpenAI summary request:", describeOpenaiError(error));
      return null;
    });
    if (!chatCompletion) {
      return text;
    }
    if (chatCompletion.choices && chatCompletion.choices.length > 0) {
      const summary = chatCompletion.choices[0].message?.content || "";
      console.log("OpenAI summary:", summary);
      return summary;
    } else {
      console.log("No summary returned from OpenAI. Using original text.");
      return text;
    }
  };

  return { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
}

export default createOpenaiChatProvider({
  client: openai,
  model: openaiLLMModel,
  provider: "openai",
  apiMode: openaiApiMode,
  includeTools: openaiEnableTools,
  stream: openaiUseStream,
  attachImages: useCapturedImageInChat,
  useImagePath: openaiUseImagePath,
  maxMessages: openaiMaxMessagesLength,
});
