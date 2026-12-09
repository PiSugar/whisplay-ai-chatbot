const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { WebSocket } = require("ws");

const { chatTurn } = require("../../dist/cloud-api/chat-turn");
const { createMeshTools } = require("../../dist/cloud-api/agent-mesh/mcp");
const { createMeshA2AProvider } = require("../../dist/cloud-api/agent-mesh/a2a");
const { createMeshInferenceProvider } = require("../../dist/cloud-api/agent-mesh/inference");
const { HatPlusDisplayServer } = require("../../dist/device/hat-plus-display");

async function httpFixture(t, handler) {
  const server = http.createServer(async (request, response) => {
    try {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      await handler(request, response, raw ? JSON.parse(raw) : null);
    } catch (error) {
      response.destroy();
      t.diagnostic(String(error));
      server.emit("fixture-error", error);
    }
  });
  const errors = [];
  server.on("fixture-error", error => errors.push(error));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(errors, []);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function json(response, value) {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

async function chat(provider, text, signal) {
  let output = "";
  let ends = 0;
  const request = () => provider.chatWithLLMStream(
    [{ role: "user", content: text }],
    content => { output += content; },
    () => { ends++; },
  );
  await (signal ? chatTurn.run(signal, request) : request());
  return { output, ends };
}

test("MCP calls only configured tools and keeps the local token off direct requests", async t => {
  const requests = [];
  const origin = await httpFixture(t, (request, response, body) => {
    const mesh = request.url === "/mesh/Peer123/mcp/product-docs";
    assert.ok(mesh || request.url === "/mcp");
    if (mesh && request.headers["x-mesh-authentication"] !== "Bearer local-token") {
      response.writeHead(403).end();
      return;
    }
    if (!mesh) assert.equal(request.headers["x-mesh-authentication"], undefined);
    if (request.method === "GET") {
      response.writeHead(405).end();
      return;
    }
    if (body.method === "initialize") {
      json(response, {
        jsonrpc: "2.0", id: body.id,
        result: { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } },
      });
    } else if (body.method === "notifications/initialized") {
      response.writeHead(202).end();
    } else {
      assert.equal(body.method, "tools/call");
      requests.push(body.params);
      json(response, { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "Read-only answer" }] } });
    }
  });
  const config = {
    AGENT_MESH_NODE_URL: origin,
    AGENT_MESH_TOKEN: "local-token",
    AGENT_MESH_MCP_ENABLED: "true",
    AGENT_MESH_MCP_PEER_ID: "Peer123",
    AGENT_MESH_MCP_SERVICE: "product-docs",
    AGENT_MESH_MCP_TOOLS: JSON.stringify([
      { name: "search_docs", description: "Read product docs", parameters: { type: "object" } },
    ]),
  };
  const [meshTool] = createMeshTools(config);
  const [directTool] = createMeshTools({ ...config, AGENT_MESH_MCP_URL: `${origin}/mcp` });
  const [denied] = createMeshTools({ ...config, AGENT_MESH_TOKEN: "denied" });
  assert.equal(meshTool.function.name, "mesh_search_docs");
  assert.equal(await meshTool.func({ query: "one" }), "Read-only answer");
  assert.equal(await directTool.func({ query: "two" }), "Read-only answer");
  assert.match(await denied.func({ query: "three" }), /^\[error\]/);
  assert.deepEqual(requests, [
    { name: "search_docs", arguments: { query: "one" } },
    { name: "search_docs", arguments: { query: "two" } },
  ]);
});

test("MCP times out while initializing and respects an interrupted turn", async t => {
  const origin = await httpFixture(t, () => {});
  const [tool] = createMeshTools({
    AGENT_MESH_MCP_ENABLED: "true",
    AGENT_MESH_MCP_URL: `${origin}/mcp`,
    AGENT_MESH_TIMEOUT_MS: "75",
    AGENT_MESH_MCP_TOOLS: '[{"name":"read","description":"Read","parameters":{"type":"object"}}]',
  });
  assert.match(await tool.func({}), /^\[error\]/);
  assert.match(await chatTurn.run(AbortSignal.abort(), () => tool.func({})), /^\[error\]/);
});

test("inference streams through the node and commits history only to the selected chat", async t => {
  const received = [];
  const origin = await httpFixture(t, (request, response, body) => {
    assert.equal(request.url, "/v1/chat/completions");
    assert.equal(request.headers["x-mesh-authentication"], "Bearer local-token");
    assert.equal(request.headers.authorization, undefined);
    assert.equal(body.model, "test-model");
    received.push(body.messages.filter(message => message.role === "user").map(message => message.content));
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"content":"Spoken answer"}}]}\n\n');
    if (body.messages.at(-1).content !== "interrupt me") response.end("data: [DONE]\n\n");
  });
  const provider = createMeshInferenceProvider({
    AGENT_MESH_NODE_URL: origin,
    AGENT_MESH_TOKEN: "local-token",
    AGENT_MESH_INFERENCE_MODEL: "test-model",
    AGENT_MESH_TIMEOUT_MS: "2000",
  });
  assert.deepEqual(await chat(provider, "first"), { output: "Spoken answer", ends: 1 });
  provider.conversations.change({ action: "create" });
  assert.deepEqual(await chat(provider, "second"), { output: "Spoken answer", ends: 1 });
  provider.conversations.change({ action: "select", id: "1" });
  const controller = new AbortController();
  let ends = 0;
  await chatTurn.run(controller.signal, () => provider.chatWithLLMStream(
    [{ role: "user", content: "interrupt me" }], () => controller.abort(), () => { ends++; },
  ));
  assert.equal(ends, 0);
  assert.deepEqual(await chat(provider, "back"), { output: "Spoken answer", ends: 1 });
  assert.deepEqual(received, [["first"], ["second"], ["first", "interrupt me"], ["first", "back"]]);
});

test("A2A resumes task and context IDs per chat and cancels interrupted work", async t => {
  const sends = [];
  let started;
  const taskStarted = new Promise(resolve => { started = resolve; });
  let canceled;
  const taskCanceled = new Promise(resolve => { canceled = resolve; });
  const origin = await httpFixture(t, (request, response, body) => {
    assert.equal(request.url, "/mesh/Peer123/a2a/support");
    assert.equal(request.headers["x-mesh-authentication"], "Bearer local-token");
    const text = value => ({ kind: "text", text: value });
    const message = (value, contextId) => ({ kind: "message", parts: [text(value)], contextId });
    const task = (id, state, contextId, value) => ({
      kind: "task", id, contextId, status: { state, ...(value ? { message: message(value) } : {}) },
    });
    let result;
    if (body.method === "message/send") {
      const input = body.params.message;
      sends.push(input);
      assert.equal(body.params.configuration.blocking, false);
      const name = input.parts[0].text;
      result = name === "first" ? task("task1", "working", "context1")
        : name === "abort" ? task("to-cancel", "working", "context1")
        : message("Reply", input.contextId ?? "context2");
    } else if (body.method === "tasks/get") {
      if (body.params.id === "to-cancel") {
        started();
        result = task("to-cancel", "working", "context1");
      } else {
        assert.equal(body.params.id, "task1");
        result = task("task1", "input-required", "context1", "Need a detail.");
      }
    } else {
      assert.equal(body.method, "tasks/cancel");
      assert.equal(body.params.id, "to-cancel");
      canceled();
      result = task("to-cancel", "canceled", "context1");
    }
    json(response, { jsonrpc: "2.0", id: body.id, result });
  });
  const provider = createMeshA2AProvider({
    AGENT_MESH_NODE_URL: origin,
    AGENT_MESH_TOKEN: "local-token",
    AGENT_MESH_A2A_PEER_ID: "Peer123",
    AGENT_MESH_A2A_SERVICE: "support",
  });
  assert.deepEqual(await chat(provider, "first"), { output: "Need a detail.", ends: 1 });
  provider.conversations.change({ action: "create" });
  assert.equal((await chat(provider, "second")).output, "Reply");
  provider.conversations.change({ action: "select", id: "1" });
  assert.equal((await chat(provider, "followup")).output, "Reply");
  assert.deepEqual(sends.map(({ contextId, taskId }) => [contextId, taskId]), [
    [undefined, undefined], [undefined, undefined], ["context1", "task1"],
  ]);

  const controller = new AbortController();
  const pending = chat(provider, "abort", controller.signal);
  await taskStarted;
  controller.abort();
  assert.deepEqual(await pending, { output: "", ends: 0 });
  await Promise.race([taskCanceled, delay(1000, undefined, { ref: false }).then(() => assert.fail("Expected cancellation"))]);
  assert.equal((await chat(provider, "after interruption")).output, "Reply");
  assert.equal(sends.at(-1).contextId, "context1");
});

test("Plus broadcasts conversations with their original creation times to browser clients", async t => {
  const originalTime = Date.UTC(2026, 11, 1, 1, 5);
  let now = originalTime;
  t.mock.method(Date, "now", () => now);
  const { createSessionProvider } = require("../../dist/cloud-api/agent-mesh/sessions");
  const provider = createSessionProvider(() => ({ resetChatHistory() {}, async chatWithLLMStream() {} }));
  const noop = () => {};
  const plus = new HatPlusDisplayServer({
    host: "127.0.0.1", port: 0, cameraAvailable: false,
    onButtonPress: noop, onButtonRelease: noop, onAutoListeningChange: noop,
    onCameraModeRequest: noop, onCameraShutterRequest: noop, onCameraBackRequest: noop, onExitApp: noop,
    onConversationRequest: request => {
      if (request) provider.conversations.change(request);
      return { conversations: provider.conversations.list() };
    },
  });
  const clients = [];
  t.after(() => {
    clients.forEach(client => client.terminate());
    plus.close();
  });
  await once(plus.server, "listening");
  const origin = `http://127.0.0.1:${plus.server.address().port}`;
  assert.match(await (await fetch(origin)).text(), /id="conversationList"/);
  for (let i = 0; i < 2; i++) {
    const client = new WebSocket(origin.replace("http", "ws") + "/ws");
    clients.push(client);
    await once(client, "open");
  }

  const receive = client => once(client, "message").then(([data]) => JSON.parse(data));
  const initial = receive(clients[0]);
  clients[0].send(JSON.stringify({ type: "get_conversations" }));
  const first = (await initial).conversations;
  assert.equal(first.activeId, "1");
  assert.equal(first.entries[0].createdAt, originalTime);
  now += 60_000;
  const changed = clients.map(receive);
  clients[0].send(JSON.stringify({ type: "change_conversation", action: "create" }));
  for (const result of await Promise.all(changed)) {
    assert.equal(result.type, "conversations");
    assert.equal(result.conversations.activeId, "2");
    assert.equal(result.conversations.entries.length, 2);
    assert.deepEqual(result.conversations.entries.map(entry => entry.createdAt), [originalTime, now]);
  }
  now += 60_000;
  const switched = clients.map(receive);
  clients[0].send(JSON.stringify({ type: "change_conversation", action: "select", id: "1" }));
  for (const result of await Promise.all(switched)) {
    assert.equal(result.conversations.activeId, "1");
    assert.deepEqual(result.conversations.entries.map(entry => entry.createdAt), [originalTime, originalTime + 60_000]);
  }
});


test("Plus restores independent dialogue for a provider with one mutable history", async () => {
  const { createPlusSessionProvider } = require("../../dist/cloud-api/plus-sessions");
  let history = [];
  const provider = createPlusSessionProvider({
    resetChatHistory() { history = []; },
    async chatWithLLMStream(messages, partial, end) {
      history.push(...messages);
      const reply = history.filter(message => message.role === "user").map(message => message.content).join(" / ");
      history.push({ role: "assistant", content: reply });
      partial(reply);
      end();
    },
  });

  assert.deepEqual(await chat(provider, "one"), { output: "one", ends: 1 });
  assert.equal((await chat(provider, "two")).output, "one / two");
  provider.conversations.change({ action: "create" });
  assert.equal((await chat(provider, "different")).output, "different");
  provider.conversations.change({ action: "select", id: "1" });
  assert.equal((await chat(provider, "three")).output, "one / two / three");
});
