import OpenAI from "openai";
import type { LLMProvider } from "../../plugin/types";
import { chatTurn } from "../chat-turn";
import { createOpenaiChatProvider } from "../openai/openai-llm";
import { type Environment, meshHeaders, meshNodeUrl, meshTimeout, turnDeadline } from "./connection";
import { createSessionProvider } from "./sessions";

export function createMeshInferenceProvider(env: Environment): LLMProvider {
  const baseURL = new URL("/v1", meshNodeUrl(env)).href;
  const model = env.AGENT_MESH_INFERENCE_MODEL?.trim();
  if (!model) throw new Error("Configure AGENT_MESH_INFERENCE_MODEL.");
  const timeout = meshTimeout(env);
  const client = new OpenAI({
    baseURL,
    apiKey: "unused",
    timeout,
    maxRetries: 0,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("Authorization");
      for (const [name, value] of Object.entries(meshHeaders(env))) headers.set(name, value);
      return fetch(input, { ...init, headers, redirect: "error" });
    },
  });
  return createSessionProvider(id => {
    const provider = createOpenaiChatProvider({
      client,
      model,
      provider: `agent-mesh-inference-${id}`,
      includeTools: env.AGENT_MESH_INFERENCE_TOOLS?.toLowerCase() === "true",
      maxToolCallDepth: 5,
      isolatedTurns: true,
    });
    return {
      ...provider,
      chatWithLLMStream: async (...args) => {
        try {
          await chatTurn.run(turnDeadline(timeout), () => provider.chatWithLLMStream(...args));
        } catch {
          if (chatTurn.getStore()?.aborted) return;
          console.warn("[Agent Mesh inference] Request failed.");
          const [, partial, end] = args;
          partial("The remote model couldn’t answer. Please try again.");
          end();
        }
      },
    };
  });
}
