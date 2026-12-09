import { noop } from "lodash";
import dotenv from "dotenv";
import { LLMServer } from "../type";
import type { LLMProvider } from "../plugin/types";
import {
  ChatWithLLMStreamFunction,
  ResetChatHistoryFunction,
  SummaryTextWithLLMFunction,
} from "./interface";
import { pluginRegistry } from "../plugin";
import { isHatPlusUiEnabled } from "../utils/hat-detect";
import { createPlusSessionProvider } from "./plus-sessions";

dotenv.config();

let _chatWithLLMStream: ChatWithLLMStreamFunction = noop as any;
let conversations: LLMProvider["conversations"];
let resetChatHistory: ResetChatHistoryFunction = noop as any;
let summaryTextWithLLM: SummaryTextWithLLMFunction = async (text, _) => text;

const MAX_FUNCTION_CALL_DEPTH = 5;
let functionCallDepth = 0;

const chatWithLLMStream: ChatWithLLMStreamFunction = async (
  inputMessages,
  partialCallback,
  endCallBack,
  partialThinkingCallback?,
  invokeFunctionCallback?,
  toolCallRounds?,
) => {
  const isTopLevel = functionCallDepth === 0;
  functionCallDepth++;
  if (functionCallDepth > MAX_FUNCTION_CALL_DEPTH) {
    console.warn(`[LLM] Function call depth exceeded ${MAX_FUNCTION_CALL_DEPTH}, stopping.`);
    functionCallDepth = 0;
    endCallBack();
    return;
  }
  try {
    return await _chatWithLLMStream(
      inputMessages,
      partialCallback,
      endCallBack,
      partialThinkingCallback,
      invokeFunctionCallback,
      toolCallRounds,
    );
  } finally {
    if (isTopLevel) {
      functionCallDepth = 0;
    }
  }
};

const llmServer: LLMServer = (
  process.env.LLM_SERVER || LLMServer.test
).toLowerCase() as LLMServer;

console.log(`Current LLM Server: ${llmServer}`);

// Activate LLM plugin
try {
  const provider = pluginRegistry.activatePluginSync<"llm">("llm", llmServer);
  const llmProvider = !provider.conversations && isHatPlusUiEnabled()
    ? createPlusSessionProvider(provider)
    : provider;
  _chatWithLLMStream = llmProvider.chatWithLLMStream;
  resetChatHistory = llmProvider.resetChatHistory;
  conversations = llmProvider.conversations;
  if (llmProvider.summaryTextWithLLM) {
    summaryTextWithLLM = llmProvider.summaryTextWithLLM;
  }
} catch (e: any) {
  console.warn(e.message);
  if (llmServer === LLMServer.agentmeshinference || llmServer === LLMServer.agentmesha2a) {
    const fallback: LLMProvider = {
      chatWithLLMStream: async (_messages, partial, end) => {
        partial("Check the Agent Mesh settings and restart Whisplay.");
        end();
      },
      resetChatHistory: noop,
    };
    const provider = isHatPlusUiEnabled() ? createPlusSessionProvider(fallback) : fallback;
    _chatWithLLMStream = provider.chatWithLLMStream;
    conversations = provider.conversations;
  }
}

const isImMode = llmServer === LLMServer.whisplayim;

export { chatWithLLMStream, resetChatHistory, summaryTextWithLLM, isImMode, conversations };
