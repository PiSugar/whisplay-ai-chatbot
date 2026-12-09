import { readFileSync } from "node:fs";
import { chatTurn } from "../chat-turn";

export type Environment = Record<string, string | undefined>;

export function meshNodeUrl(env: Environment): URL {
  const url = new URL(env.AGENT_MESH_NODE_URL || "http://127.0.0.1:8080");
  if (!["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("AGENT_MESH_NODE_URL must be a loopback HTTP(S) origin.");
  }
  return url;
}

export function meshHeaders(env: Environment): Record<string, string> {
  const tokenPath = env.AGENT_MESH_TOKEN_PATH?.trim();
  const token = (tokenPath ? readFileSync(tokenPath, "utf8") : env.AGENT_MESH_TOKEN)?.trim();
  if (!token) throw new Error("Configure AGENT_MESH_TOKEN_PATH or AGENT_MESH_TOKEN.");
  return { "X-Mesh-Authentication": `Bearer ${token}` };
}

export function meshServiceUrl(env: Environment, type: "mcp" | "a2a", peer: string, service: string): URL {
  if (!/^[a-zA-Z0-9]+$/.test(peer) || !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(service)) {
    throw new Error(`Configure an Agent Mesh peer ID and service name for ${type.toUpperCase()}.`);
  }
  return new URL(`/mesh/${peer}/${type}/${service}`, meshNodeUrl(env));
}

export function meshTimeout(env: Environment): number {
  const timeout = Number(env.AGENT_MESH_TIMEOUT_MS || 30_000);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300_000) {
    throw new Error("AGENT_MESH_TIMEOUT_MS must be between 1 and 300000.");
  }
  return timeout;
}

export function turnDeadline(ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  const signal = chatTurn.getStore();
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
