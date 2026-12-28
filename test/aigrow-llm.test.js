const assert = require("node:assert/strict");
const { test } = require("node:test");

process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";
process.env.OPENAI_API_KEY = "unrelated-key";
process.env.AIGROW_ENABLE_TOOLS = "true";
process.env.AIGROW_MAX_MESSAGES_LENGTH = "1";

const { chatTurn } = require("../dist/cloud-api/chat-turn");
const { llmFuncMap, llmTools } = require("../dist/config/llm-tools");
const { codingModelName, compatibleProviders } = require("../dist/core/app-studio/coding-model-config");
const path = require.resolve("../dist/cloud-api/aigrow/aigrow-llm");
const calls = [];
const requests = [];
const clients = [];
let respond;
llmFuncMap.testVolume = async args => {
  calls.push(args);
  return "[success]ok";
};
llmTools.push({
  type: "function",
  function: { name: "testVolume", parameters: {} },
  func: llmFuncMap.testVolume,
});

const sdk = require("openai");
require.cache[require.resolve("openai")].exports = {
  ...sdk,
  OpenAI: class {
    constructor(options) {
      clients.push(options);
      this.chat = { completions: { create: async (body, options) => {
        requests.push({ body, options });
        return respond(requests.length);
      } } };
    }
  },
};

function load({ key = "test-key", model = "", stream = false } = {}) {
  process.env.AIGROW_API_KEY = key;
  process.env.AIGROW_LLM_MODEL = model;
  process.env.AIGROW_USE_STREAM = String(stream);
  requests.length = calls.length = clients.length = 0;
  delete require.cache[path];
  return require(path).default;
}

async function ask(provider) {
  let ends = 0;
  let reply = "";
  await provider.chatWithLLMStream(
    [{ role: "user", content: "volume 3" }],
    text => { reply += text; },
    () => { ends++; },
  );
  assert.equal(ends, 1);
  return reply;
}

test("a missing key never falls back to the OpenAI account", async () => {
  const provider = load({ key: " " });
  assert.equal(await ask(provider), "");
  assert.equal(await provider.summaryTextWithLLM("original", "shorten"), "original");
  assert.equal(clients.length, 0);
  assert.equal(requests.length, 0);
});

test("chat and App Studio share the provider settings and support a separate coding model", async () => {
  const provider = load();
  respond = async () => ({ choices: [{ message: { content: "ok" } }] });
  assert.equal(await ask(provider), "ok");
  assert.equal(clients[0].apiKey, "test-key");
  assert.equal(clients[0].baseURL, "https://aigrow.gg/v1");
  assert.equal(requests[0].body.model, "claude-haiku-5.5");
  assert.deepEqual(compatibleProviders.get("aigrow"), [
    "AIGROW_API_KEY", clients[0].baseURL,
  ]);
  process.env.CODING_LLM_MODEL = "";
  assert.equal(codingModelName("aigrow"), "claude-haiku-5.5");
  process.env.CODING_LLM_MODEL = "coding-model";
  assert.equal(codingModelName("aigrow"), "coding-model");
  assert.equal(await provider.summaryTextWithLLM("chat", "shorten"), "ok");
  assert.equal(requests[1].body.stream, false);
});

test("streamed tool fragments produce one action and preserve the question during follow-up", async () => {
  const provider = load({ stream: true, model: "custom/model" });
  respond = async function* (n) {
    if (n === 1) {
      yield { choices: [{ delta: { tool_calls: [
        { index: 0, id: "volume", type: "function", function: { name: "testVolume", arguments: '{"level":' } },
      ] } }] };
      yield { choices: [{ delta: { tool_calls: [
        { index: 0, function: { arguments: "3}" } },
      ] } }] };
      yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
      yield { choices: [] }; // Optional usage chunk.
    } else {
      yield { choices: [{ delta: { content: "Done." } }] };
    }
  };
  assert.equal(await ask(provider), "Done.");
  assert.deepEqual(calls, [{ level: 3 }]);
  assert.equal(requests[0].body.model, "custom/model");
  assert.equal(requests[0].body.tools.find(t => t.function.name === "testVolume").function.parameters.type, "object");
  const messages = requests[1].body.messages;
  assert.deepEqual(messages.map(m => m.role), ["system", "user", "assistant", "tool"]);
  assert.equal(messages.at(-1).tool_call_id, "volume");
});

test("a cancelled reply cannot change device state or emit text", async () => {
  const provider = load();
  const controller = new AbortController();
  respond = async () => {
    controller.abort();
    return { choices: [{ finish_reason: "tool_calls", message: { content: "Done.", tool_calls: [
      { id: "late", type: "function", function: { name: "testVolume", arguments: "{}" } },
    ] } }] };
  };
  assert.equal(await chatTurn.run(controller.signal, () => ask(provider)), "");
  assert.equal(requests[0].options.signal, controller.signal);
  assert.equal(calls.length, 0);
});

test("invalid tool arguments are returned to the model without running the action", async () => {
  const provider = load();
  respond = async n => n === 1
    ? { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [
        { id: "bad", type: "function", function: { name: "testVolume", arguments: '{"level":' } },
      ] } }] }
    : { choices: [{ message: { content: "Try again." } }] };
  assert.equal(await ask(provider), "Try again.");
  assert.equal(calls.length, 0);
  assert.match(requests[1].body.messages.at(-1).content, /not run/);
});

for (const stream of [true, false]) {
  const mode = stream ? "streaming" : "non-streaming";
  for (const reason of ["length", "content_filter", "stop", null]) {
    test(`${mode} ignores tool calls without confirmed completion (${reason})`, async () => {
      const provider = load({ stream });
      const call = {
        id: "volume", type: "function",
        function: { name: "testVolume", arguments: '{"level":3}' },
      };
      respond = n => {
        assert.equal(n, 1);
        if (!stream) {
          return { choices: [{ message: { tool_calls: [call] }, finish_reason: reason }] };
        }
        return (async function* () {
          yield { choices: [{ delta: { tool_calls: [{ ...call, index: 0 }] }, finish_reason: null }] };
          if (reason) yield { choices: [{ delta: {}, finish_reason: reason }] };
        })();
      };
      assert.equal(await ask(provider), "");
      assert.deepEqual(calls, []);
      assert.equal(requests.length, 1);
    });
  }
}

for (const [name, index] of [["missing", undefined], ["negative", -1], ["non-integral", 0.5]]) {
  test(`a valid call beside one with a ${name} index runs no action and ends once`, async () => {
    const provider = load({ stream: true });
    const call = id => ({
      id, type: "function",
      function: { name: "testVolume", arguments: '{"level":3}' },
    });
    respond = async function* () {
      yield { choices: [{ delta: { tool_calls: [{ ...call("valid"), index: 0 }] } }] };
      yield { choices: [{ delta: { tool_calls: [{ ...call("invalid"), index }] } }] };
      yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
    };
    // ask() also checks that the end callback ran exactly once.
    assert.equal(await ask(provider), "");
    assert.deepEqual(calls, []);
    assert.equal(requests.length, 1);
  });
}
