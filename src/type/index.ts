export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: FunctionCall[];
  tool_call_id?: string;
  /** Provider-specific thinking trace used by DeepSeek and MiniMax tool-call history. */
  reasoning_content?: string;
  /** Ordered OpenRouter reasoning blocks, including provider-specific signatures. */
  reasoning_details?: Record<string, unknown>[];
  /** DeepSeek-managed web search / URL-reading calls retained across turns. */
  server_tool_calls?: any[];
}

export interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string
  tool_calls?: OllamaFunctionCall[][];
  tool_name?: string;
  tool_call_id?: string;
}

export enum ASRServer {
  eai182x = "eai182x",
  test = "test",
  volcengine = "volcengine",
  tencent = "tencent",
  openai = "openai",
  gemini = "gemini",
  vosk = "vosk",
  whisper = "whisper",
  whisperhttp = "whisper-http",
  llm8850whisper = "llm8850whisper",
  fasterwhisper = "faster-whisper",
  zipformer = "zipformer",
  hailowhisper = "hailowhisper",
  picovoice = "picovoice",
  deepseek = "deepseek",
}

export enum LLMServer {
  agentmeshinference = "agent-mesh-inference",
  agentmesha2a = "agent-mesh-a2a",
  eai182x = "eai182x",
  test = "test",
  volcengine = "volcengine",
  openai = "openai",
  ollama = "ollama",
  gemini = "gemini",
  grok = "grok",
  anthropic = "anthropic",
  minimax = "minimax",
  kimi = "kimi",
  qwen = "qwen",
  llm8850 = "llm8850",
  whisplayim = "whisplay-im",
  imagetooldirect = "image-tool-direct",
  perplexity = "perplexity",
  openrouter = "openrouter",
  atlascloud = "atlascloud",
  requesty = "requesty",
  atlara = "atlara",
  hopscotch = "hopscotch",
  straitly = "straitly",
  cheaperinference = "cheaper-inference",
  bf16 = "bf16",
  infer = "infer",
  trustedrouter = "trustedrouter",
  anubisrouter = "anubis-router",
  quicksilverpro = "quicksilverpro",
  deepseek = "deepseek",
}

export enum TTSServer {
  eai182x = "eai182x",
  test = "test",
  volcengine = "volcengine",
  openai = "openai",
  tencent = "tencent",
  gemini = "gemini",
  piper = "piper",
  piperhttp = "piper-http",
  espeakng = "espeak-ng",
  llm8850melotts = "llm8850melotts",
  supertonic = "supertonic",
  picovoice = "picovoice",
  deepseek = "deepseek",
}

export enum VectorDBServer {
  qdrant = "qdrant",
  aws = "aws",
}

export enum EmbeddingServer {
  ollama = "ollama",
  aws = "aws",
}

export enum ImageGenerationServer {
  minimax = "minimax",
  openai = "openai",
  gemini = "gemini",
  volcengine = "volcengine",
  llm8850lcm = "llm8850lcm",
  martllm = "martllm",
  deftrouter = "deftrouter",
}

export enum VisionServer {
  eai182x = "eai182x",
  ollama = "ollama",
  openai = "openai",
  gemini = "gemini",
  volcengine = "volcengine",
  deepseek = "deepseek",
  atlascloud = "atlascloud",
}


export interface FunctionCall {
  function: {
    arguments: string;
    name?: string;
  };
  id?: string;
  index: number;
  type?: string;
}

// {"function":{"index":0,"name":"setVolume","arguments":{"percent":50}}}
export interface OllamaFunctionCall {
  id?: string;
  function: {
    index: number;
    name: string;
    arguments: Record<string, any>;
  };
}


export type LLMFunc = (params: any) => Promise<string>

export interface LLMTool {
  id?: string;
  type: "function";
  function: {
    name: string
    description: string
    parameters: {
      type?: string
      properties?: {
        [key: string]: {
          type: string
          description: string
          enum?: string[]
          items?: {
            type: string
            description?: string
            properties?: {
              [key: string]: {
                type: string
                description: string
              }
            }
            required?: string[]
          }
        }
      }
      items?: {
        type: string
        description: string
      }
      required?: string[]
    }
  }
  func: LLMFunc
}

export enum ToolReturnTag {
  Success = "[success]",
  Error = "[error]",
  Response = "[response]", // use as assistant response
}

export type TTSResult = {
  filePath?: string;
  base64?: string;
  buffer?: Buffer;
  duration: number;
};
