const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { test } = require("node:test");
const vm = require("node:vm");

function load(relative, { env = {}, imports = {}, globals = {} } = {}) {
  const file = path.join(__dirname, "../../dist", relative);
  const realRequire = createRequire(file);
  const exports = {};
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    exports,
    require: id => {
      if (id === "dotenv") return { config() {} };
      return Object.hasOwn(imports, id) ? imports[id] : realRequire(id);
    },
    process: { env },
    console: { log() {}, warn() {}, error() {} },
    ...globals,
  }, { filename: file });
  return exports;
}

const user = content => ({ role: "user", content });
const plain = value => JSON.parse(JSON.stringify(value));

async function ask(provider, text) {
  let reply = "";
  let ends = 0;
  await provider.chatWithLLMStream([user(text)], delta => { reply += delta; }, () => { ends++; });
  assert.equal(ends, 1);
  return reply;
}

function dispatcher(env, provider, name = "test") {
  const displayEnv = { ...env, LLM_SERVER: name };
  const hatDetect = load("utils/hat-detect.js", { env: displayEnv });
  return load("cloud-api/llm.js", {
    env: displayEnv,
    imports: {
      "../utils/hat-detect": hatDetect,
      "../plugin": { pluginRegistry: { activatePluginSync: () => provider } },
    },
  });
}

const singleHat = { WHISPLAY_HAT_MODEL: "hat" };

test("classic HAT and a disabled Plus UI keep the original single provider", async () => {
  for (const env of [singleHat, { WHISPLAY_HAT_MODEL: "hat-plus", WHISPLAY_HAT_PLUS_ENABLED: "false" }]) {
    const received = [];
    let resets = 0;
    const provider = dispatcher(env, {
      resetChatHistory() { resets++; },
      async chatWithLLMStream(messages, partial, end) {
        received.push(messages);
        partial("Original reply");
        end();
      },
    });

    assert.equal(provider.conversations, undefined);
    assert.equal(await ask(provider, "First"), "Original reply");
    assert.equal(await ask(provider, "Second"), "Original reply");
    assert.deepEqual(received, [[user("First")], [user("Second")]]);
    assert.equal(resets, 0);
    provider.resetChatHistory();
    assert.equal(resets, 1);
  }
});

const baseImports = {
  fs: { writeFileSync() {} },
  "../../utils/dir": { chatHistoryDir: "/fixture" },
  "../../utils/image": {},
  "../../utils": {},
  "../context-window": { compactMessagesForContextWindow: async () => {} },
};

test("single-session OpenAI continues using the Responses stream and normal history reset", async () => {
  const requests = [];
  let idle = false;
  const provider = load("cloud-api/openai/openai-llm.js", {
    imports: {
      ...baseImports,
      "../../config/llm-config": {
        systemPrompt: "System", shouldResetChatHistory: () => idle, updateLastMessageTime: () => {},
      },
      "../../config/llm-tools": { llmTools: [], llmFuncMap: {} },
      "./openai": { openaiLLMModel: "fixture", openai: {
        responses: { async *create(request) {
          requests.push(plain(request.input).map(({ role, content }) => [role, content]));
          yield { type: "response.output_text.delta", delta: "Response" };
        } },
      } },
    },
  }).default;
  const llm = dispatcher(singleHat, provider, "openai");

  await ask(llm, "First");
  await ask(llm, "Follow-up");
  idle = true;
  await ask(llm, "After idle");
  assert.deepEqual(requests, [
    [["system", "System"], ["user", "First"]],
    [["system", "System"], ["user", "First"], ["assistant", "Response"], ["user", "Follow-up"]],
    [["system", "System"], ["user", "After idle"]],
  ]);
});

test("classic Gemini keeps its SDK dialogue while Plus restores only the selected Gemini chat", async () => {
  const requests = [];
  const gemini = load("cloud-api/gemini/gemini-llm.js", {
    imports: {
      ...baseImports,
      "../../config/llm-config": {
        systemPrompt: "System", shouldResetChatHistory: () => true, updateLastMessageTime: () => {},
      },
      "../../config/llm-tools": { llmFuncMap: {}, llmToolsForGemini: [] },
      "./gemini": { geminiModel: "fixture", gemini: {
        chats: { create({ history: messages = [] }) {
          const history = [...messages];
          return {
            getHistory: () => [...history],
            async *sendMessageStream({ message }) {
              const previous = history.filter(entry => entry.role === "user").flatMap(entry => entry.parts.map(part => part.text));
              const incoming = message.map(part => part.text);
              requests.push(plain({ previous, incoming }));
              history.push({ role: "user", parts: message }, { role: "model", parts: [{ text: "Reply" }] });
              yield { text: "Reply" };
            },
          };
        } },
      } },
    },
  }).default;

  const registrations = [];
  load("plugin/builtin/llm.js", {
    imports: {
      "../registry": { pluginRegistry: { register: plugin => registrations.push(plugin) } },
      "../../cloud-api/gemini/gemini-llm": { default: gemini },
    },
  }).registerLLMPlugins();
  const builtIn = registrations.find(plugin => plugin.name === "gemini").activate();

  const classic = dispatcher(singleHat, builtIn, "gemini");
  await ask(classic, "Classic one");
  await ask(classic, "Classic two");
  assert.deepEqual(requests.splice(0), [
    { previous: [], incoming: ["Classic one"] },
    { previous: ["Classic one"], incoming: ["Classic two"] },
  ]);

  const plus = dispatcher({ WHISPLAY_HAT_MODEL: "hat-plus" }, builtIn, "gemini");
  await ask(plus, "A1");
  await ask(plus, "A2");
  plus.conversations.change({ action: "create" });
  await ask(plus, "B1");
  plus.conversations.change({ action: "select", id: "1" });
  await ask(plus, "A3");
  assert.deepEqual(requests, [
    { previous: [], incoming: ["A1"] },
    { previous: ["A1"], incoming: ["A2"] },
    { previous: [], incoming: ["B1"] },
    { previous: ["A1", "A2"], incoming: ["A3"] },
  ]);
});

test("classic Whisplay IM sends the original bridge payload without a conversation ID", async () => {
  const requests = [];
  const im = load("cloud-api/whisplay-im/whisplay-im.js", {
    env: { WHISPLAY_IM_TOKEN: "fixture-token" },
    imports: { "../../utils/image": {} },
    globals: {
      setTimeout, clearTimeout, AbortController,
      async fetch(url, request) {
        requests.push({ url, headers: plain(request.headers), body: JSON.parse(request.body) });
        return { ok: true };
      },
    },
  });
  const classic = dispatcher(singleHat, im.default, "whisplay-im");
  assert.equal(classic.isImMode, true);
  assert.equal(classic.conversations, undefined);
  assert.equal(await ask(classic, "Classic request"), "");
  assert.deepEqual(requests, [{
    url: "http://127.0.0.1:18888/whisplay-im/inbox",
    headers: { "Content-Type": "application/json", Authorization: "Bearer fixture-token" },
    body: { message: "Classic request", messages: [user("Classic request")] },
  }]);
});
