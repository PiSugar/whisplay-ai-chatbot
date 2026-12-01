import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { LLMProvider } from "../../plugin/types";
import { chatTurn } from "../chat-turn";
import { type Environment, meshHeaders, meshServiceUrl, meshTimeout, turnDeadline } from "./connection";
import { createSessionProvider } from "./sessions";

interface Part {
  kind: string;
  text?: string;
}

interface AgentMessage {
  kind: "message";
  contextId?: string;
  parts: Part[];
}

interface AgentTask {
  kind: "task";
  id: string;
  contextId: string;
  status: { state: string; message?: AgentMessage };
  artifacts?: { parts: Part[] }[];
  history?: (AgentMessage & { role: string })[];
}

const textParts = (parts: Part[] = []) =>
  parts.filter(part => part.kind === "text").map(part => part.text || "").join("\n").trim();

export function createMeshA2AProvider(env: Environment): LLMProvider {
  const url = meshServiceUrl(env, "a2a", env.AGENT_MESH_A2A_PEER_ID || "", env.AGENT_MESH_A2A_SERVICE || "");
  const timeout = meshTimeout(env);
  const rpc = async (method: string, params: unknown, signal: AbortSignal): Promise<AgentTask | AgentMessage> => {
    const id = randomUUID();
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: { ...meshHeaders(env), "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`A2A returned HTTP ${response.status}.`);
    }
    const { id: replyId, result, error } = await response.json();
    if (id !== replyId || error || (result?.kind !== "message" && result?.kind !== "task")) {
      throw new Error(`A2A ${method} failed${typeof error?.code === "number" ? ` (code ${error.code})` : ""}.`);
    }
    return result;
  };

  return createSessionProvider(() => {
    let contextId: string | undefined;
    let inputTaskId: string | undefined;
    return {
      resetChatHistory: () => { contextId = inputTaskId = undefined; },
      chatWithLLMStream: async (messages, partial, end) => {
        const text = [...messages].reverse().find(message => message.role === "user")?.content;
        if (!text) { end(); return; }

        const signal = turnDeadline(timeout);
        let taskId: string | undefined;
        try {
          let result = await rpc("message/send", {
            message: {
              kind: "message",
              messageId: randomUUID(),
              role: "user",
              parts: [{ kind: "text", text }],
              ...(contextId ? { contextId } : {}),
              ...(inputTaskId ? { taskId: inputTaskId } : {}),
            },
            configuration: { blocking: false, acceptedOutputModes: ["text/plain"] },
          }, signal);
          while (result.kind === "task" && ["submitted", "working"].includes(result.status.state)) {
            taskId = result.id;
            await delay(350, undefined, { signal });
            result = await rpc("tasks/get", { id: taskId, historyLength: 2 }, signal);
          }

          signal.throwIfAborted();
          if (result.kind === "message") {
            const reply = textParts(result.parts);
            if (!reply) throw new Error("The A2A agent returned no text.");
            contextId = result.contextId ?? contextId;
            inputTaskId = undefined;
            partial(reply);
          } else {
            const state = result.status.state;
            if (state !== "completed" && state !== "input-required") {
              inputTaskId = undefined;
              throw new Error(`A2A task ended with state ${state}.`);
            }
            const reply = textParts(result.status.message?.parts) ||
              textParts(result.artifacts?.flatMap(artifact => artifact.parts)) ||
              textParts(result.history?.filter(message => message.role === "agent").at(-1)?.parts);
            if (!reply) throw new Error("The A2A agent returned no text.");
            contextId = result.contextId;
            inputTaskId = state === "input-required" ? result.id : undefined;
            partial(reply);
          }
          end();
        } catch (error) {
          const interrupted = chatTurn.getStore()?.aborted;
          if (taskId && signal.aborted) {
            if (inputTaskId === taskId) inputTaskId = undefined;
            void rpc("tasks/cancel", { id: taskId }, AbortSignal.timeout(5000)).catch(() => {});
          }
          if (interrupted) return;
          console.warn("[Agent Mesh A2A]", error instanceof Error ? error.message : "Request failed.");
          partial("The remote agent couldn’t answer. Please try again.");
          end();
        }
      },
    };
  });
}
