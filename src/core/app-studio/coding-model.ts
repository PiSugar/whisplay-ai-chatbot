import { chatToolOptions } from "../../cloud-api/openai/models";
import Anthropic from "@anthropic-ai/sdk";
import { FunctionCallingConfigMode } from "@google/genai";
import OpenAI from "openai";
import { proxyFetch } from "../../cloud-api/proxy-fetch";
import { gemini } from "../../cloud-api/gemini/gemini";
import { openai } from "../../cloud-api/openai/openai";
import { deepseek, deepseekBaseUrl } from "../../cloud-api/deepseek/deepseek";
import { aiapiNetwork } from "../../cloud-api/aiapi-network/aiapi-network";

import { AppOutputError, AppStudioError } from "./studio";
import { CodingMode, codingMode, codingModelName, compatibleProviders } from "./coding-model-config";

export type CodingMessage = { role: "user" | "assistant"; content: string };
export type CodingTool = "action" | "full" | "title";
export type CodingModel = (
  system: string,
  messages: CodingMessage[],
  signal: AbortSignal,
  tool: CodingTool,
  mode?: CodingMode,
) => Promise<unknown>;

const env = process.env;
const submitAppAction = {
  name: "submit_app_action",
  description: "Submit an actual app update, a necessary clarification, or a request for device diagnostics. An update requires code.",
  parameters: {
    type: "object" as const,
    properties: {
      action: { type: "string", enum: ["editApp", "publishApp", "reply", "inspectHardware"] },
      reply: { type: "string", description: "Brief user-facing summary or clarification. Required except for inspectHardware." },
      title: { type: "string", description: "Suggested name only for a new app." },
      html: { type: "string", description: "Complete standalone HTML document. Required for publishApp." },
      files: { type: "object", additionalProperties: { type: "string" }, description: "Optional full map of relative asset file paths to their text contents." },
      edits: {
        type: "array",
        description: "Required for editApp. Apply each literal replacement in order. Each oldText must match exactly once.",
        items: {
          type: "object",
          properties: { file: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } },
          required: ["oldText", "newText"],
        },
      },
    },
    required: ["action"],
  },
};

function diagnosticValue(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,96}$/.test(value) ? value : undefined;
}

function deepSeekRequestError(error: unknown): AppStudioError {
  const apiError = error instanceof OpenAI.APIError ? error : undefined;
  const status = apiError?.status;
  console.warn("[AppStudio] DeepSeek request error", {
    status, code: diagnosticValue(apiError?.code), requestId: diagnosticValue(apiError?.requestID),
  });
  if (status === 401 || status === 403) return new AppStudioError("DeepSeek rejected the API credentials. Check the coding configuration.");
  if (status === 402) return new AppStudioError("DeepSeek reports insufficient credit for app generation.");
  if (status === 429) return new AppStudioError("DeepSeek is rate limiting requests. Wait a moment and tap Retry.");
  if (status === 400 || status === 422) return new AppStudioError("DeepSeek rejected the coding request. Check the configured model and endpoint.");
  if (status !== undefined && status >= 500) return new AppStudioError("DeepSeek is temporarily unavailable. Tap Retry to try again.");
  return new AppStudioError("Unable to reach DeepSeek or receive its response. Tap Retry to try again.");
}

export function toolDefinition(tool: CodingTool, mode: CodingMode = codingMode()) {
  if (tool === "title") return {
    name: "submit_app_title",
    description: "Submit a short title in the user's language.",
    parameters: {
      type: "object" as const,
      properties: { title: { type: "string" } },
      required: ["title"],
    },
  };
  if (mode === "prompt") return submitAppAction;
  const { parameters } = submitAppAction;
  const { action } = parameters.properties;
  return { ...submitAppAction, parameters: { ...parameters, properties: {
    ...parameters.properties, action: { ...action, enum: [...action.enum, "readDeviceApi"] },
  } } };
}

function toolInput(
  name: string,
  calls: { name?: string; input?: unknown }[] | undefined,
): unknown {
  if (calls?.length !== 1 || calls[0].name !== name) {
    throw new AppOutputError("invalid_action", "The coding model did not submit the required tool call. Check that the model supports tools, or tap Retry.");
  }
  const input = calls[0].input;
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    throw new AppOutputError("invalid_action", "The coding model returned invalid tool arguments. Tap Retry to try again.");
  }
}

function checkFinish(reason: string | null | undefined): void {
  if (reason === "length" || reason === "max_tokens" || reason === "max_output_tokens" || reason === "MAX_TOKENS") {
    throw new AppOutputError("truncated", "The coding model's response was cut off. Tap Retry or ask for a smaller change.");
  }
  if (reason === "content_filter" || reason === "refusal" || reason === "SAFETY") {
    throw new AppStudioError("The coding model filtered the response. Rephrase the app request and try again.");
  }
}

function compatible(client: OpenAI, model: string, nativeDeepSeek = false): CodingModel {
  return async (system, messages, signal, kind, workflowMode) => {
    const tool = toolDefinition(kind, workflowMode);
    const response = await client.chat.completions.create({
      model, messages: [{ role: "system", content: system }, ...messages],
      ...chatToolOptions(model),
      tools: [{ type: "function", function: tool }],
      tool_choice: { type: "function", function: { name: tool.name } },
      ...(nativeDeepSeek ? {
        thinking: { type: "disabled" },
        max_tokens: kind === "full" ? 65_536 : kind === "title" ? 512 : 16_384,
      } : {}),
    }, { signal }).catch(error => {
      signal.throwIfAborted();
      if (nativeDeepSeek) throw deepSeekRequestError(error);
      const status = error instanceof OpenAI.APIError ? error.status : undefined;
      if (status === 400 || status === 422) {
        throw new AppStudioError("The coding endpoint rejected the tool request. Select a model that supports function calling.");
      }
      throw error;
    });
    const choice = response.choices?.[0];
    const calls = choice?.message?.tool_calls?.map(call =>
      call.type === "function" ? { name: call.function.name, input: call.function.arguments } : {});
    if (nativeDeepSeek) {
      console.info("[AppStudio] DeepSeek completion", {
        requestId: diagnosticValue(response._request_id ?? response.id),
        tool: tool.name, finish: diagnosticValue(choice?.finish_reason), toolCalls: calls?.length ?? 0,
        outputTokens: Number.isSafeInteger(response.usage?.completion_tokens) ? response.usage?.completion_tokens : undefined,
      });
    }
    checkFinish(choice?.finish_reason);
    return toolInput(tool.name, calls);
  };
}

function localModelFetch(endpoint: string): typeof fetch {
  const { hostname } = new URL(endpoint);
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ? fetch : proxyFetch;
}

export function createCodingModel(provider: string): CodingModel | undefined {
  const model = codingModelName(provider);
  if (!model) return;
  if (provider === "openai" && openai) {
    const mode = env.OPENAI_API_MODE?.toLowerCase();
    const official = !env.OPENAI_API_BASE_URL || new URL(env.OPENAI_API_BASE_URL).hostname === "api.openai.com";
    if (mode === "responses" || (mode !== "chat-completions" && official)) {
      const client = openai;
      return async (system, input, signal, kind, workflowMode) => {
        const tool = toolDefinition(kind, workflowMode);
        const response = await client.responses.create({
          model, instructions: system, input, store: false,
          tools: [{ type: "function", ...tool, strict: false }],
          tool_choice: { type: "function", name: tool.name },
        }, { signal });
        checkFinish(response.incomplete_details?.reason);
        return toolInput(tool.name, response.output.flatMap(item =>
          item.type === "function_call" ? [{ name: item.name, input: item.arguments }] : []));
      };
    }
    return compatible(openai, model);
  }
  if (provider === "deepseek" && deepseek) {
    return compatible(deepseek, model, new URL(deepseekBaseUrl).hostname === "api.deepseek.com");
  }
  if (provider === "aiapi-network" && aiapiNetwork) return compatible(aiapiNetwork, model);
  if (provider === "anthropic" && env.ANTHROPIC_API_KEY) {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, fetch: proxyFetch as typeof fetch });
    return async (system, messages, signal, kind, workflowMode) => {
      const tool = toolDefinition(kind, workflowMode);
      const response = await client.messages.create({
        model, system, messages, max_tokens: kind === "title" ? 512 : 16384,
        tools: [{ name: tool.name, description: tool.description, input_schema: tool.parameters }],
        tool_choice: { type: "tool", name: tool.name },
      }, { signal });
      checkFinish(response.stop_reason);
      return toolInput(tool.name, response.content.flatMap(block =>
        block.type === "tool_use" ? [{ name: block.name, input: block.input }] : []));
    };
  }
  if (provider === "gemini" && gemini) {
    const client = gemini;
    return async (system, messages, signal, kind, workflowMode) => {
      const tool = toolDefinition(kind, workflowMode);
      const response = await client.models.generateContent({
        model,
        contents: messages.map(message => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: message.content }],
        })),
        config: {
          systemInstruction: system, abortSignal: signal,
          tools: [{ functionDeclarations: [{
            name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters,
          }] }],
          toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: [tool.name] } },
        },
      });
      checkFinish(response.candidates?.[0]?.finishReason);
      return toolInput(tool.name, response.functionCalls?.map(call => ({ name: call.name, input: call.args })));
    };
  }
  if (provider === "ollama") {
    const endpoint = (env.OLLAMA_ENDPOINT || "http://localhost:11434").replace(/\/+$/, "");
    const request = localModelFetch(endpoint);
    return async (system, messages, signal, kind, workflowMode) => {
      const tool = toolDefinition(kind, workflowMode);
      const response = await request(`${endpoint}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "system", content: system }, ...messages],
          stream: false,
          tools: [{ type: "function", function: tool }],
          think: false,
        }),
        signal,
      });
      if (!response.ok) {
        throw new AppStudioError(`Ollama rejected the tool request (HTTP ${response.status}). Check that the configured model supports tools.`);
      }
      const result = await response.json();
      checkFinish(result.done_reason);
      return toolInput(tool.name, result.message?.tool_calls?.map((call: { function?: { name?: string; arguments?: unknown } }) =>
        ({ name: call.function?.name, input: call.function?.arguments })));
    };
  }
  if (provider === "eai182x") {
    const endpoint = env.EAI182X_API_BASE_URL || "http://127.0.0.1:8080/v1";
    const apiKey = env.EAI182X_API_KEY || "local";
    const client = new OpenAI({ apiKey, baseURL: endpoint, fetch: localModelFetch(endpoint) });
    return compatible(client, model);
  }
  const providerSettings = compatibleProviders.get(provider);
  if (providerSettings) {
    const [key, defaultEndpoint, endpointKey, defaultHeaders] = providerSettings;
    if (env[key]) {
      const baseURL = (endpointKey && env[endpointKey] || defaultEndpoint).replace(/\/chat\/completions\/?$/, "");
      return compatible(new OpenAI({ apiKey: env[key], baseURL, defaultHeaders, fetch: proxyFetch }), model);
    }
  }
}
