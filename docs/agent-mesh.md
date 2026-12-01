# Agent Mesh on Whisplay

Whisplay can call MCP tools, stream from a shared inference backend, and talk
to an A2A agent through [Google Agent Mesh](https://github.com/google/agentmesh).
Install the node separately. The examples use the interfaces documented for
[v0.3.0](https://github.com/google/agentmesh/releases/tag/v0.3.0).

## Connect two nodes

1. Start a [private Mesh](https://google.github.io/agentmesh/docs/getting-started/your-own-mesh/)
   on a workstation or server. In the [Mesh policy](https://google.github.io/agentmesh/docs/reference/policy/),
   grant the service host publish access and the Pi call access to the service
   names below. Remove the initial development policy’s wildcard grants.
2. Run `agentmesh-node` on the service host and Pi. Enroll both in your Mesh.
   Leave the Pi node's HTTP listener on loopback and configure the chatbot to
   read the local node API token as its service user. The enrollment token is
   used by the Mesh node to join.
3. Use the node's [discovery API](https://google.github.io/agentmesh/docs/reference/node-api/#service-discovery-over-http)
   or the Mesh console to find the publishing peer ID. Give the Pi identity
   permission to call the selected service.

Open `whisplay configure` and choose **Integration & Network → Agent Mesh**
to edit node credentials, MCP tools, remote inference, and A2A settings. To select
a Mesh LLM, set `LLM_SERVER` under **Core**.

Shared settings in the chatbot's `.env`:

```dotenv
AGENT_MESH_NODE_URL=http://127.0.0.1:8080
AGENT_MESH_TOKEN_PATH=/home/pi/.config/agentmesh/api-token
AGENT_MESH_TIMEOUT_MS=30000
```

Replace the path with the one printed by your node. Restart Whisplay after
changing its configuration. The token file is read for each request, so the
chatbot can use a rotated token on the next request.

## 1. Call a remote MCP tool

Run a Streamable HTTP MCP server on the service host with a read-only
`search_docs` tool taking a string `query`. Add this entry to the publishing
node's configuration:

```yaml
version: v1alpha1
services:
  - type: mcp
    name: product-docs
    target_url: http://127.0.0.1:7777/mcp
```

Configure Whisplay with a function-calling LLM and add these settings:

```dotenv
AGENT_MESH_MCP_ENABLED=true
AGENT_MESH_MCP_PEER_ID=<publishing-node-peer-id>
AGENT_MESH_MCP_SERVICE=product-docs
AGENT_MESH_MCP_TOOLS='[{"name":"search_docs","description":"Search Whisplay product documentation","parameters":{"type":"object","properties":{"query":{"type":"string","description":"Search terms"}},"required":["query"]}}]'
```

Whisplay registers the explicitly configured tools at startup with a `mesh_`
prefix for the model. Tool calls send those arguments to the remote service.
The model receives text or structured output. `AGENT_MESH_MCP_URL` can point
the same adapter at a directly reachable, unauthenticated Streamable HTTP
endpoint. Whisplay sends its Mesh token only to the local Mesh node.

## 2. Stream from a Mesh model

On the service host, start Ollama with the intended model available and publish
its OpenAI-compatible endpoint:

```yaml
services:
  - type: inference
    name: workstation-ollama
    target_url: http://127.0.0.1:11434
```

This example is an additional entry under the publishing node's `services`.
On the Pi, select a model exposed by the local node's `/v1/models`:

```dotenv
LLM_SERVER=agent-mesh-inference
AGENT_MESH_INFERENCE_MODEL=<model-id>
# Enable only with a model that supports tool calling.
# AGENT_MESH_INFERENCE_TOOLS=true
```

The model receives the session's chat history and prompts from enabled
Whisplay RAG and memory features. When tool calling is enabled, it receives
the active Whisplay tool definitions and can request their use. ASR and TTS
use their own existing settings.

## 3. Delegate the conversation to an A2A agent

Publish a text-capable [A2A 0.3 JSON-RPC agent](https://google.github.io/agentmesh/docs/use-cases/chat-a2a/)
with a root HTTP interface. Use the publishing node's configuration:

```yaml
services:
  - type: a2a
    name: product-support
    target_url: http://127.0.0.1:7777/
```

Configure Whisplay:

```dotenv
LLM_SERVER=agent-mesh-a2a
AGENT_MESH_A2A_PEER_ID=<publishing-node-peer-id>
AGENT_MESH_A2A_SERVICE=product-support
```

Whisplay sends the current user text and the remote context ID. It polls
running tasks, continues tasks that ask for input, and speaks returned text.
On interruption or timeout it requests cancellation once it has a task ID.
The remote agent controls whether it can cancel the task. Only the transcript
for the current turn is sent, along with the A2A context and task identifiers
when available.

## Switch conversations on Whisplay Plus

Tap the list icon next to **Settings**, then select a chat or choose **New chat**
while Whisplay is idle. The first user input becomes the title, and each row
shows its creation time. The active chat is highlighted. Hat Plus defaults to
chat bubbles. Select **Classic** under **Settings → Conversation display** to
restore the original display.

Both Mesh LLM providers keep separate context for each chat. The device shares
the active selection across its browser clients. A provider with one mutable
history restores the selected chat's text dialogue after switching. Whisplay
IM can route replies to their original chat if the bridge returns the
`conversationId` from its poll response. There are up to 12 conversations per
chatbot process. They survive browser reconnects and are cleared on chatbot
restart. Enabled long-term memory features still use their existing
device-wide storage.

## Validate on a Pi

- Ask the same question with a direct MCP endpoint and through the Mesh.
  Compare time to first audio and record Pi CPU and memory usage.
- Remove the caller's service grant, then check the denied request and recovery.
- Disconnect the node mid-turn and interrupt a slow reply with the button.
  The next turn should work without displaying or speaking the old result.
- Give two Plus conversations distinct facts, then return to each conversation
  and ask it to recall its own fact.
