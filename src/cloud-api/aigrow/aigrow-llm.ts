import dotenv from "dotenv";
import { writeFileSync } from "fs";
import { join } from "path";
import { OpenAI } from "openai";
import { extractToolResponse, stimulateStreamResponse } from "../../config/common";
import {
  maxToolRounds,
  shouldResetChatHistory,
  systemPrompt,
  updateLastMessageTime,
} from "../../config/llm-config";
import { llmFuncMap, llmTools } from "../../config/llm-tools";
import { FunctionCall, Message, ToolReturnTag } from "../../type";
import { combineFunction } from "../../utils";
import { chatHistoryDir } from "../../utils/dir";
import { chatTurn } from "../chat-turn";
import { compactMessagesForContextWindow } from "../context-window";
import { ChatWithLLMStreamFunction, SummaryTextWithLLMFunction } from "../interface";
import { fetchModelCatalog } from "../model-catalog";
import { proxyFetch } from "../proxy-fetch";
import { captureTurnPhoto, messagesWithTurnPhoto } from "../turn-photo";

dotenv.config();

const baseURL = "https://aigrow.gg/v1";
const apiKey = process.env.AIGROW_API_KEY?.trim();
const model = process.env.AIGROW_LLM_MODEL?.trim() || "claude-haiku-5.5";
const enableTools = (process.env.AIGROW_ENABLE_TOOLS || "true").toLowerCase() === "true";
const useStream = (process.env.AIGROW_USE_STREAM || "true").toLowerCase() === "true";
const usePhoto = process.env.USE_CAPTURED_IMAGE_IN_CHAT?.toLowerCase() === "true";
const maxMessages = parseInt(process.env.AIGROW_MAX_MESSAGES_LENGTH || "0", 10);
const client = apiKey ? new OpenAI({ apiKey, baseURL, fetch: proxyFetch }) : null;

// Some device tools take no arguments and supply an empty schema. Chat
// Completions expects an object schema even for these tools.
const chatTools = llmTools.map(({ type, function: fn }) => ({
  type,
  function: {
    ...fn,
    parameters: { type: "object", properties: {}, ...fn.parameters },
  },
}));

async function resolveContextWindow() {
  const models = await fetchModelCatalog(`${baseURL}/models`, apiKey);
  return Number(models.find(item => item.id === model)?.context_length);
}

const historyPath = join(chatHistoryDir, `aigrow_chat_history_${Date.now()}.json`);
let history: Message[] = [{ role: "system", content: systemPrompt }];
let generation = 0;

function resetChatHistory() {
  generation++;
  history = [{ role: "system", content: systemPrompt }];
}

function appendPrompt(input: Message[]): Message[] {
  const messages = [...history, ...input];
  if (!(maxMessages > 0) || messages.length <= maxMessages + 1) return messages;

  // A restored HAT+ session can include earlier turns before the new prompt.
  // Keep the last question, any preceding memory context and whole tool exchanges.
  let prompt = input.map(m => m.role).lastIndexOf("user");
  if (prompt < 0) prompt = 0;
  while (prompt > 0 && input[prompt - 1].role === "system") prompt--;
  let start = Math.min(history.length + prompt, messages.length - maxMessages);
  while (start > 1 && messages[start].role === "tool") start--;
  return [messages[0], ...messages.slice(start)];
}

async function runTool(
  call: FunctionCall,
  invoke?: (name: string, result?: string) => void,
): Promise<string> {
  const { name, arguments: raw } = call.function;
  if (!name || !Object.prototype.hasOwnProperty.call(llmFuncMap, name)) {
    return `Function ${name} not found`;
  }
  let args;
  try {
    args = JSON.parse(raw);
  } catch {
    return `Error: arguments for ${name} are not valid JSON. The tool was not run.`;
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return `Error: ${name} expects an object. The tool was not run.`;
  }
  try {
    invoke?.(name);
    const result = await llmFuncMap[name](args);
    invoke?.(name, result);
    return result;
  } catch (error) {
    return `Error executing function ${name}: ${String(error)}`;
  }
}

const chatWithLLMStream: ChatWithLLMStreamFunction = async (
  input = [], partial, end, _thinking, invoke, toolRounds = 0,
) => {
  if (!client) {
    console.error("[AIGROW] Set AIGROW_API_KEY to enable chat.");
    end();
    return;
  }

  if (shouldResetChatHistory()) resetChatHistory();
  updateLastMessageTime();
  const current = ++generation;
  const signal = chatTurn.getStore();
  const cancelled = () => signal?.aborted || generation !== current;
  // Keep in-flight compaction and tool calls separate from any newer turn.
  const messages = appendPrompt(input);
  let photo;
  try {
    for (let round = toolRounds; !cancelled(); round++) {
      const tools = enableTools && round < maxToolRounds && chatTools.length ? chatTools : undefined;
      await compactMessagesForContextWindow({
        provider: "aigrow",
        model, messages, tools,
        contextWindowResolver: resolveContextWindow,
        invokeFunctionCallback: invoke,
      });
      if (cancelled()) return;
      if (usePhoto && round === toolRounds) photo = captureTurnPhoto(input);

      const request = {
        model,
        messages: messagesWithTurnPhoto(messages, photo) as OpenAI.Chat.ChatCompletionMessageParam[],
        tools,
      };
      const options = signal ? { signal } : undefined;
      let content = "";
      let calls: FunctionCall[] = [];
      let finishReason: string | null | undefined;
      if (useStream) {
        const stream = await client.chat.completions.create({ ...request, stream: true }, options);
        const fragments: FunctionCall[][] = [];
        for await (const chunk of stream) {
          if (cancelled()) return;
          const choice = chunk.choices?.[0];
          // Usage-only chunks may follow the terminal choice.
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          const delta = choice?.delta;
          if (delta?.content) {
            content += delta.content;
            partial(delta.content);
          }
          if (tools && delta?.tool_calls) {
            // combineFunction drops a call whose index is not an array position,
            // so a broken batch would look complete afterwards.
            if (delta.tool_calls.some(call => !Number.isInteger(call?.index) || call.index < 0)) {
              throw new Error("Invalid tool call index. No tools were run.");
            }
            fragments.push(delta.tool_calls as FunctionCall[]);
          }
        }
        calls = combineFunction(fragments);
      } else {
        const reply = await client.chat.completions.create({ ...request, stream: false }, options);
        if (cancelled()) return;
        finishReason = reply.choices[0]?.finish_reason;
        const message = reply.choices[0]?.message;
        content = message?.content || "";
        if (content) partial(content);
        calls = (message?.tool_calls || []).flatMap((call, index) =>
          call.type === "function" ? [{ ...call, index }] : [],
        );
      }
      if (cancelled()) return;
      if (!tools || !calls.length) {
        if (content) messages.push({ role: "assistant", content });
        return;
      }

      // A truncated response can still contain valid JSON for a device action.
      if (finishReason !== "tool_calls") {
        throw new Error("Unconfirmed tool completion. No tools were run.");
      }
      if (Array.from(calls).some(call => !call?.id || !call.function?.name)) {
        throw new Error("Incomplete tool call.");
      }
      const results = await Promise.all(calls.map(async (call): Promise<Message> => ({
        role: "tool",
        tool_call_id: call.id,
        content: cancelled() ? "Turn cancelled." : await runTool(call, invoke),
      })));
      if (generation !== current) return;
      messages.push({ role: "assistant", content, tool_calls: calls }, ...results);
      if (cancelled()) return;
      const direct = results.find(result => result.content.startsWith(ToolReturnTag.Response));
      if (direct) {
        const response = extractToolResponse(direct.content);
        messages.push({ role: "assistant", content: response });
        await stimulateStreamResponse({
          content: response,
          partialCallback: text => { if (!cancelled()) partial(text); },
          endResolve: () => {},
          endCallback: () => {},
        });
        return;
      }
    }
  } catch (error) {
    if (!cancelled()) console.error("[AIGROW] Chat failed:", String(error));
  } finally {
    if (current === generation) {
      history = messages;
      try {
        writeFileSync(historyPath, JSON.stringify(history, null, 2));
      } catch (error) {
        console.error("[AIGROW] Cannot save chat history:", String(error));
      }
    }
    end();
  }
};

const summaryTextWithLLM: SummaryTextWithLLMFunction = async (text, prompt) => {
  if (!client) return text;
  try {
    const reply = await client.chat.completions.create({
      model,
      messages: [{ role: "system", content: prompt }, { role: "user", content: text }],
      stream: false,
    });
    return reply.choices[0]?.message.content || text;
  } catch (error) {
    console.error("[AIGROW] Summary failed:", String(error));
    return text;
  }
};

export default { chatWithLLMStream, resetChatHistory, summaryTextWithLLM };
