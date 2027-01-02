import { defaultOpenaiLLMModel } from "../../cloud-api/openai/models";

const modelSettings = new Map<string, [envKey: string, fallback: string]>([
  ["openai", ["OPENAI_LLM_MODEL", defaultOpenaiLLMModel]],
  ["deepseek", ["DEEPSEEK_LLM_MODEL", "deepseek-flash"]],
  ["anthropic", ["ANTHROPIC_LLM_MODEL", "claude-opus-4-5"]],
  ["gemini", ["GEMINI_MODEL", "gemini-2.5-flash"]],
  ["ollama", ["OLLAMA_MODEL", "deepseek-r1:1.5b"]],
  ["eai182x", ["EAI182X_LLM_MODEL", "Qwen3.5-2B"]],
  ["grok", ["GROK_LLM_MODEL", "grok-4-latest"]],
  ["kimi", ["KIMI_LLM_MODEL", "moonshot-v1-8k"]],
  ["minimax", ["MINIMAX_LLM_MODEL", "MiniMax-Text-01"]],
  ["qwen", ["QWEN_LLM_MODEL", "qwen-plus"]],
  ["volcengine", ["VOLCENGINE_DOUBAO_LLM_MODEL", "doubao-seed-2-1-lite-260915"]],
  ["openrouter", ["OPENROUTER_LLM_MODEL", "openai/gpt-4o"]],
  ["atlascloud", ["ATLASCLOUD_LLM_MODEL", "deepseek-ai/deepseek-v4-flash"]],
  ["requesty", ["REQUESTY_LLM_MODEL", "openai/gpt-4o"]],
  ["atlara", ["ATLARA_LLM_MODEL", "DeepSeek-V4.1-Flash"]],
  ["hopscotch", ["HOPSCOTCH_LLM_MODEL", "z-ai/glm-5.3"]],
  ["straitly", ["STRAITLY_LLM_MODEL", "deepseek/deepseek-v4-1-flash-1017"]],
  ["cheaper-inference", ["CHEAPER_INFERENCE_LLM_MODEL", "gpt-5.4-mini"]],
  ["bf16", ["BF16_LLM_MODEL", "deepseek/deepseek-v4.1-flash-uncensored-fast"]],
  ["infer", ["INFER_LLM_MODEL", "infer/gpt-6.3-astra:low-cost"]],
  ["trustedrouter", ["TRUSTEDROUTER_LLM_MODEL", "deepseek/deepseek-v4-flash"]],
  ["anubis-router", ["ANUBIS_ROUTER_LLM_MODEL", "deepseek/deepseek-v4.1-flash"]],
  ["quicksilverpro", ["QUICKSILVERPRO_LLM_MODEL", "deepseek-v4.1-flash-1214"]],
]);

export const compatibleProviders = new Map<string, [secretKey: string, defaultEndpoint: string, endpointKey?: string, defaultHeaders?: Record<string, string>]>([
  ["grok", ["GROK_API_KEY", "https://api.x.ai/v1"]],
  ["kimi", ["KIMI_API_KEY", "https://api.moonshot.cn/v1", "KIMI_API_URL"]],
  ["minimax", ["MINIMAX_API_KEY", "https://api.minimax.chat/v1", "MINIMAX_API_URL"]],
  ["qwen", ["QWEN_API_KEY", "https://dashscope.aliyuncs.com/compatible-mode/v1", "QWEN_API_URL"]],
  ["volcengine", ["VOLCENGINE_DOUBAO_ACCESS_TOKEN", "https://ark.cn-beijing.volces.com/api/v3"]],
  ["openrouter", ["OPENROUTER_API_KEY", "https://openrouter.ai/api/v1"]],
  ["atlascloud", ["ATLASCLOUD_API_KEY", "https://api.atlascloud.ai/v1"]],
  ["requesty", ["REQUESTY_API_KEY", "https://router.requesty.ai/v1"]],
  ["atlara", ["ATLARA_API_KEY", "https://api.atlara.ai/v1"]],
  ["hopscotch", ["HOPSCOTCH_API_KEY", "https://api.hopscotchlabs.ai/v1"]],
  ["straitly", ["STRAITLY_API_KEY", "https://api.straitly.ai/v1"]],
  ["cheaper-inference", ["CHEAPER_INFERENCE_API_KEY", "https://api.cheaperinference.com/v1"]],
  ["bf16", ["BF16_API_KEY", "https://api.bf16.ai/v1"]],
  ["infer", ["INFER_API_KEY", "https://infer.flow7.org/v1"]],
  ["trustedrouter", ["TRUSTEDROUTER_API_KEY", "https://api.trustedrouter.com/v1", undefined, { "X-Title": "Whisplay AI Chatbot" }]],
  ["anubis-router", ["ANUBIS_ROUTER_API_KEY", "https://api.anubisrouter.com/v1"]],
  ["quicksilverpro", ["QUICKSILVERPRO_API_KEY", "https://api.quicksilverpro.io/v1"]],
]);

export function codingModelName(provider: string): string | undefined {
  const settings = modelSettings.get(provider);
  if (!settings) return;
  const [envKey, fallback] = settings;
  return process.env.CODING_LLM_MODEL?.trim() || process.env[envKey] || fallback;
}

export type CodingMode = "skill" | "prompt";

export function codingMode(): CodingMode {
  return process.env.CODING_LLM_MODE?.trim().toLowerCase() === "prompt" ? "prompt" : "skill";
}
