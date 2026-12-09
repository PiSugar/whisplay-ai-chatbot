import axios from "axios";
import * as fs from "fs";
import { createInterface } from "readline";
import * as path from "path";
import moment from "moment";
import { get, isEmpty } from "lodash";
import {
  maxToolRounds,
  shouldResetChatHistory,
  systemPrompt,
  updateLastMessageTime,
} from "../../config/llm-config";
import { combineFunction } from "../../utils";
import { llmTools, llmFuncMap } from "../../config/llm-tools";
import dotenv from "dotenv";
import { FunctionCall, Message, ToolReturnTag } from "../../type";
import {
  ChatWithLLMStreamFunction,
  SummaryTextWithLLMFunction,
} from "../interface";
import { chatHistoryDir } from "../../utils/dir";
import {
  extractToolResponse,
  stimulateStreamResponse,
} from "../../config/common";
import { compactMessagesForContextWindow } from "../context-window";
dotenv.config();

const minimaxApiKey = process.env.MINIMAX_API_KEY || "";
const minimaxLLMModel = process.env.MINIMAX_LLM_MODEL || "MiniMax-M3.1-Flash";
const minimaxApiUrl =
  process.env.MINIMAX_API_URL || "https://api.minimaxi.com/v1/chat/completions";

const chatHistoryFileName = `minimax_chat_history_${moment().format(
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
  partialCallback: (partialAnswer: string) => void,
  endCallback: () => void,
  partialThinkingCallback?: (partialThinking: string) => void,
  invokeFunctionCallback?: (functionName: string, result?: string) => void,
  toolCallRounds = 0,
): Promise<void> => {
  const canCallTools = toolCallRounds < maxToolRounds;
  if (!minimaxApiKey) {
    console.error("MiniMax API key is not set.");
    return;
  }
  if (shouldResetChatHistory()) {
    resetChatHistory();
  }
  updateLastMessageTime();
  messages.push(...inputMessages);
  await compactMessagesForContextWindow({
    provider: "minimax",
    model: minimaxLLMModel,
    messages,
    tools: canCallTools ? llmTools : undefined,
    invokeFunctionCallback,
  });

  let endResolve: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    endResolve = resolve;
  }).finally(() => {
    fs.writeFileSync(
      path.join(chatHistoryDir, chatHistoryFileName),
      JSON.stringify(messages, null, 2),
    );
  });

  let partialAnswer = "";
  let partialThinking = "";
  const functionCallsPackages: any[] = [];

  try {
    const response = await axios.post(
      minimaxApiUrl,
      {
        model: minimaxLLMModel,
        messages,
        stream: true,
        tools: canCallTools ? llmTools : undefined,
        temperature: 0.7,
      },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${minimaxApiKey}`,
        },
        responseType: "stream",
      },
    );

    const lines = createInterface({ input: response.data, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return;

      try {
        const delta = JSON.parse(data).choices?.[0]?.delta;
        if (delta?.reasoning_content) {
          partialThinking += delta.reasoning_content;
          partialThinkingCallback?.(delta.reasoning_content);
        }
        if (delta?.tool_calls?.length) {
          functionCallsPackages.push(delta.tool_calls);
        }
        if (delta?.content) {
          partialAnswer += delta.content;
          partialCallback(delta.content);
        }
      } catch (error) {
        console.error("Error parsing data:", error, data);
      }
    });

    lines.on("close", async () => {
      console.log("Stream ended");
      const functionCalls = canCallTools ? combineFunction(functionCallsPackages) : [];
      console.log("functionCalls: ", JSON.stringify(functionCalls));
      messages.push({
        role: "assistant",
        content: partialAnswer,
        ...(partialThinking ? { reasoning_content: partialThinking } : {}),
        tool_calls: functionCalls.length ? functionCalls : undefined,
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
                `Error parsing arguments for function ${name}:`,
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
          console.log(
            `[LLM] Tool response starts with "[response]", return it directly.`,
          );
          newMessages.push({
            role: "assistant",
            content: responseContent,
          });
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
    });
  } catch (error: any) {
    console.error("Error:", error.message);
  }

  return promise;
};

const summaryTextWithLLM: SummaryTextWithLLMFunction = async (
  text: string,
  promptPrefix: string,
): Promise<string> => {
  if (!minimaxApiKey) {
    console.error("MiniMax API key is not set. Using original text.");
    return text;
  }
  const response = await axios
    .post(
      minimaxApiUrl,
      {
        model: minimaxLLMModel,
        messages: [
          {
            role: "user",
            content: `${promptPrefix}\n\n${text}\n\n`,
          },
        ],
        stream: false,
      },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${minimaxApiKey}`,
        },
      },
    )
    .catch((error) => {
      console.log("Error during MiniMax summary request:", error.message);
      return null;
    });
  if (!response) {
    return text;
  }
  const summary = get(response, "data.choices[0].message.content", "");
  if (summary) {
    console.log("MiniMax summary:", summary);
    return summary;
  } else {
    console.log("No summary returned from MiniMax. Using original text.");
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
