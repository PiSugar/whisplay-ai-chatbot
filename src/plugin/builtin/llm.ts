import { pluginRegistry } from "../registry";
import { LLMPlugin } from "../types";

const NOT_CONFIGURED_MSG = "LLM service is not configured. Please set LLM_SERVER in your .env file.";

export function registerLLMPlugins(): void {
  pluginRegistry.register({
    name: "agent-mesh-inference",
    displayName: "Agent Mesh Inference",
    version: "1.0.0",
    type: "llm",
    activate: ctx => require("../../cloud-api/agent-mesh/inference").createMeshInferenceProvider(ctx.env),
  } as LLMPlugin);
  pluginRegistry.register({
    name: "agent-mesh-a2a",
    displayName: "Agent Mesh A2A",
    version: "1.0.0",
    type: "llm",
    activate: ctx => require("../../cloud-api/agent-mesh/a2a").createMeshA2AProvider(ctx.env),
  } as LLMPlugin);

  pluginRegistry.register({
    name: "test",
    displayName: "Test LLM (Not Configured)",
    version: "1.0.0",
    type: "llm",
    description: "Placeholder LLM plugin that reminds users to configure LLM_SERVER",
    activate: () => {
      return {
        chatWithLLMStream: async (
          _inputMessages: any[],
          partialCallback: (partialAnswer: string) => void,
          endCallBack: () => void,
        ) => {
          console.warn(NOT_CONFIGURED_MSG);
          partialCallback(NOT_CONFIGURED_MSG);
          endCallBack();
        },
        resetChatHistory: () => {},
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "volcengine",
    displayName: "Volcengine LLM",
    version: "1.0.0",
    type: "llm",
    description: "Volcengine (ByteDance) large language model",
    activate: () => {
      const mod = require("../../cloud-api/volcengine/volcengine-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "openai",
    displayName: "OpenAI LLM",
    version: "1.0.0",
    type: "llm",
    description: "OpenAI GPT language model",
    activate: () => {
      const mod = require("../../cloud-api/openai/openai-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "deepseek",
    displayName: "DeepSeek LLM",
    version: "1.0.0",
    type: "llm",
    description: "DeepSeek Responses and Chat Completions APIs",
    activate: () => {
      const mod = require("../../cloud-api/deepseek/deepseek-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "ollama",
    displayName: "Ollama LLM",
    version: "1.0.0",
    type: "llm",
    description: "Ollama local large language model",
    activate: () => {
      const mod = require("../../cloud-api/local/ollama-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "gemini",
    displayName: "Gemini LLM",
    version: "1.0.0",
    type: "llm",
    description: "Google Gemini language model",
    activate: () => {
      const mod = require("../../cloud-api/gemini/gemini-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        resetSessionHistory: mod.resetSessionHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "grok",
    displayName: "Grok LLM",
    version: "1.0.0",
    type: "llm",
    description: "xAI Grok language model",
    activate: () => {
      const mod = require("../../cloud-api/grok/grok-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "anthropic",
    displayName: "Anthropic Claude LLM",
    version: "1.0.0",
    type: "llm",
    description: "Anthropic Claude language model",
    activate: () => {
      const mod = require("../../cloud-api/anthropic/anthropic-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "minimax",
    displayName: "MiniMax LLM",
    version: "1.0.0",
    type: "llm",
    description: "MiniMax large language model",
    activate: () => {
      const mod = require("../../cloud-api/minimax/minimax-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "kimi",
    displayName: "Kimi LLM",
    version: "1.0.0",
    type: "llm",
    description: "Moonshot AI Kimi large language model",
    activate: () => {
      const mod = require("../../cloud-api/kimi/kimi-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "qwen",
    displayName: "Qwen LLM",
    version: "1.0.0",
    type: "llm",
    description: "Alibaba Cloud Qwen (通义千问) large language model",
    activate: () => {
      const mod = require("../../cloud-api/qwen/qwen-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "llm8850",
    displayName: "LLM8850 LLM",
    version: "1.0.0",
    type: "llm",
    description: "LLM8850 local language model",
    activate: () => {
      const mod = require("../../cloud-api/local/llm8850-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "whisplay-im",
    displayName: "Whisplay IM",
    version: "1.0.0",
    type: "llm",
    description: "Whisplay IM bridge mode",
    activate: () => {
      const mod = require("../../cloud-api/whisplay-im/whisplay-im").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "perplexity",
    displayName: "Perplexity LLM",
    version: "1.0.0",
    type: "llm",
    description: "Perplexity AI language model",
    activate: () => {
      const mod = require("../../cloud-api/perplexity/perplexity-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "openrouter",
    displayName: "OpenRouter LLM",
    version: "1.0.0",
    type: "llm",
    description: "OpenRouter AI model router (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/openrouter/openrouter-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "atlascloud",
    displayName: "Atlas Cloud LLM",
    version: "1.0.0",
    type: "llm",
    description: "Atlas Cloud AI model gateway (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/atlascloud/atlascloud-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "requesty",
    displayName: "Requesty LLM",
    version: "1.0.0",
    type: "llm",
    description: "Requesty AI model router (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/requesty/requesty-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "atlara",
    displayName: "Atlara LLM",
    version: "1.0.0",
    type: "llm",
    description: "Atlara local-first AI API (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/atlara/atlara-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "hopscotch",
    displayName: "Hopscotch LLM",
    version: "1.0.0",
    type: "llm",
    description: "Hopscotch LLM router (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/hopscotch/hopscotch-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "straitly",
    displayName: "Straitly LLM",
    version: "1.0.0",
    type: "llm",
    description: "Straitly AI gateway (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/straitly/straitly-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "cheaper-inference",
    displayName: "Cheaper Inference LLM",
    version: "1.0.0",
    type: "llm",
    description: "Cheaper Inference (OpenAI-compatible)",
    activate: () => require("../../cloud-api/cheaper-inference/cheaper-inference-llm").default,
  } as LLMPlugin);

  pluginRegistry.register({
    name: "bf16",
    displayName: "BF16 LLM",
    version: "1.0.0",
    type: "llm",
    description: "BF16 AI inference API (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/bf16/bf16-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "infer",
    displayName: "Infer LLM",
    version: "1.0.0",
    type: "llm",
    description: "Infer by Flow7 model API (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/infer/infer-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "trustedrouter",
    displayName: "TrustedRouter LLM",
    version: "1.0.0",
    type: "llm",
    description: "TrustedRouter LLM router (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/trustedrouter/trustedrouter-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "anubis-router",
    displayName: "Anubis Router LLM",
    version: "1.0.0",
    type: "llm",
    description: "Anubis Router LLM gateway (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/anubis-router/anubis-router-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "quicksilverpro",
    displayName: "QuickSilver Pro LLM",
    version: "1.0.0",
    type: "llm",
    description: "QuickSilver Pro LLM gateway (OpenAI-compatible)",
    activate: () => {
      const mod = require("../../cloud-api/quicksilverpro/quicksilverpro-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "image-tool-direct",
    displayName: "Image Tool Direct LLM",
    version: "1.0.0",
    type: "llm",
    description: "Directly forwards user text to image-generation tool",
    activate: () => {
      const mod = require("../../cloud-api/local/image-generation-tool-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "aws",
    displayName: "AWS Bedrock LLM",
    version: "1.0.0",
    type: "llm",
    description: "Amazon Bedrock language model",
    activate: () => {
      const mod = require("../../cloud-api/aws/aws-llm").default;
      return {
        chatWithLLMStream: mod.chatWithLLMStream,
        resetChatHistory: mod.resetChatHistory,
        summaryTextWithLLM: mod.summaryTextWithLLM,
      };
    },
  } as LLMPlugin);

  pluginRegistry.register({
    name: "eai182x",
    displayName: "EAI182X-M2",
    version: "1.0.0",
    type: "llm",
    description: "Local chat through RKLLM3 Server",
    activate: (ctx) => {
      const { createEai182xClient, EAI182X_DEFAULT_MODEL } = require("../../cloud-api/local/eai182x");
      const { createOpenaiChatProvider } = require("../../cloud-api/openai/openai-llm");
      const { env } = ctx;
      const model = env.EAI182X_LLM_MODEL || EAI182X_DEFAULT_MODEL;
      const contextSize = Number(env.EAI182X_CONTEXT_SIZE);
      const inlineVision = env.VISION_SERVER?.toLowerCase() === "eai182x" &&
        (!env.EAI182X_VISION_MODEL || env.EAI182X_VISION_MODEL === model);
      return createOpenaiChatProvider({
        client: createEai182xClient(env),
        model,
        provider: "eai182x",
        includeTools: env.EAI182X_ENABLE_TOOLS?.toLowerCase() !== "false",
        attachImages: inlineVision && env.USE_CAPTURED_IMAGE_IN_CHAT?.toLowerCase() !== "false",
        rememberImages: inlineVision,
        contextWindow: Number.isSafeInteger(contextSize) && contextSize > 0 ? contextSize : 4096,
      });
    },
  } as LLMPlugin);
}
