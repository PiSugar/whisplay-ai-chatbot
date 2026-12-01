import type { LLMTool } from "../../type";
import { type Environment, meshHeaders, meshServiceUrl, meshTimeout, turnDeadline } from "./connection";

interface ToolConfig {
  name: string;
  description: string;
  parameters: LLMTool["function"]["parameters"];
}

export function createMeshTools(env: Environment): LLMTool[] {
  if (env.AGENT_MESH_MCP_ENABLED?.toLowerCase() !== "true") return [];
  const directUrl = env.AGENT_MESH_MCP_URL?.trim();
  const url = directUrl
    ? new URL(directUrl)
    : meshServiceUrl(env, "mcp", env.AGENT_MESH_MCP_PEER_ID || "", env.AGENT_MESH_MCP_SERVICE || "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("Configure an HTTP(S) MCP endpoint without embedded credentials.");
  }
  const configs: unknown = JSON.parse(env.AGENT_MESH_MCP_TOOLS || "[]");
  if (!Array.isArray(configs) || configs.length === 0) {
    throw new Error("AGENT_MESH_MCP_TOOLS must contain at least one tool definition.");
  }
  const names = new Set<string>();
  const timeout = meshTimeout(env);

  return configs.map((tool: ToolConfig) => {
    if (!tool || typeof tool.name !== "string" || !/^[\w-]{1,59}$/.test(tool.name) ||
        names.has(tool.name) || typeof tool.description !== "string" || !tool.description.trim() ||
        tool.parameters?.type !== "object" || Array.isArray(tool.parameters)) {
      throw new Error("Each MCP tool needs a unique name, description, and object parameter schema.");
    }
    names.add(tool.name);
    return {
      type: "function",
      function: {
        name: `mesh_${tool.name}`,
        description: tool.description,
        parameters: tool.parameters,
      },
      func: async (args: Record<string, unknown>) => {
        const signal = turnDeadline(timeout);
        try {
          const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
            import("@modelcontextprotocol/sdk/client/index.js"),
            import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
          ]);
          const client = new Client({ name: "whisplay", version: "1.0.0" });
          const transport = new StreamableHTTPClientTransport(url, {
            requestInit: { headers: directUrl ? undefined : meshHeaders(env) },
            fetch: (input, init) => {
              const deadline = init?.method === "DELETE" ? AbortSignal.timeout(1000) : signal;
              return fetch(input, {
                ...init,
                redirect: "error",
                signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
              });
            },
          });
          try {
            await client.connect(transport);
            const result = await client.callTool({ name: tool.name, arguments: args }, undefined, { signal });
            signal.throwIfAborted();
            if (result.isError) return "[error] Remote tool reported a failure.";
            const text = Array.isArray(result.content)
              ? result.content.flatMap(item => item?.type === "text" && typeof item.text === "string" ? [item.text] : []).join("\n")
              : "";
            const output = text || (result.structuredContent ? JSON.stringify(result.structuredContent) : "");
            return output ? output.slice(0, 12_000) : "[error] Remote tool returned no text.";
          } finally {
            if (transport.sessionId) await transport.terminateSession().catch(() => {});
            await client.close();
          }
        } catch {
          return "[error] Remote tool unavailable or interrupted.";
        }
      },
    };
  });
}
