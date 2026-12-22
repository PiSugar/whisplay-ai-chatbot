const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");

process.env.REQUESTY_API_KEY = "test-key";
process.env.REQUESTY_LLM_MODEL = "openai/gpt-4o-mini";
process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";

// Replace the OpenAI client with a scripted one before the provider loads.
const requests = [];
const requestOptions = [];
let respond = async () => {
  throw new Error("no response scripted");
};
const realOpenAI = require("openai");
require.cache[require.resolve("openai")].exports = {
  ...realOpenAI,
  OpenAI: class {
    constructor() {
      this.chat = {
        completions: {
          create: async (params, options) => {
            requests.push(JSON.parse(JSON.stringify(params)));
            requestOptions.push(options);
            return respond(params, requests.length);
          },
        },
      };
    }
  },
};

const { llmFuncMap } = require("../dist/config/llm-tools");
const { chatTurn } = require("../dist/cloud-api/chat-turn");
const toolCalls = [];
llmFuncMap.requestyTestDirect = async (args) => {
  toolCalls.push(["requestyTestDirect", args]);
  return "[response]Volume set.";
};
llmFuncMap.requestyTestSuccess = async (args) => {
  toolCalls.push(["requestyTestSuccess", args]);
  return "[success]ok";
};

const providerPath = path.join(__dirname, "../dist/cloud-api/requesty/requesty-llm.js");
const loadProvider = (useStream, maxMessages = 0) => {
  process.env.REQUESTY_MAX_MESSAGES_LENGTH = String(maxMessages);
  process.env.REQUESTY_USE_STREAM = useStream ? "true" : "false";
  delete require.cache[providerPath];
  const provider = require(providerPath).default;
  provider.resetChatHistory();
  requests.length = 0;
  requestOptions.length = 0;
  toolCalls.length = 0;
  return provider;
};

const runTurn = async (provider, content) => {
  let ends = 0;
  let text = "";
  await provider.chatWithLLMStream(
    [{ role: "user", content }],
    (partial) => {
      text += partial;
    },
    () => {
      ends += 1;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  return { ends, text };
};

const completion = (message) => ({ choices: [{ message: { role: "assistant", ...message } }] });
const call = (id, name, args = {}) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const emptyAssistant = (msg) => msg.role === "assistant" && !msg.content && !msg.tool_calls;

test("a direct tool response stays in history for the next turn", async () => {
  const provider = loadProvider(false);
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_1", "requestyTestDirect", { volume: 3 })] })
      : completion({ content: "Done." });

  const first = await runTurn(provider, "set the volume to 3");
  assert.equal(first.ends, 1);
  assert.equal(first.text, "Volume set.");
  assert.deepEqual(toolCalls, [["requestyTestDirect", { volume: 3 }]]);

  await runTurn(provider, "thanks");
  const history = requests[1].messages;
  const toolCallIndex = history.findIndex((m) => m.tool_calls?.[0]?.id === "call_1");
  assert.ok(toolCallIndex > 0);
  assert.deepEqual(history.slice(toolCallIndex + 1, toolCallIndex + 4), [
    { role: "tool", content: "[response]Volume set.", tool_call_id: "call_1" },
    { role: "assistant", content: "Volume set." },
    { role: "user", content: "thanks" },
  ]);
});

for (const ids of [["call_a"], ["call_a", "call_b"]]) {
  test(`non-streaming mode runs ${ids.length} complete tool call(s)`, async () => {
    const provider = loadProvider(false, 1);
    respond = async (_params, n) =>
      n === 1
        ? completion({
            content: null,
            tool_calls: ids.map((id, i) => call(id, "requestyTestSuccess", { i })),
          })
        : completion({ content: "All done." });

    const result = await runTurn(provider, "do it");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "All done.");
    assert.deepEqual(
      toolCalls,
      ids.map((_, i) => ["requestyTestSuccess", { i }]),
    );
    const assistant = requests[1].messages.find((m) => m.role === "assistant");
    assert.equal(assistant.role, "assistant");
    assert.deepEqual(assistant.tool_calls.map((call) => call.id), ids);
    const toolMessages = requests[1].messages.filter((m) => m.role === "tool");
    assert.deepEqual(
      toolMessages.map((m) => m.tool_call_id),
      ids,
    );
  });
}

test("a rejected request finishes the turn once without an empty reply", async () => {
  const provider = loadProvider(false);
  respond = async (_params, n) => {
    if (n === 1) throw new Error("upstream unavailable");
    return completion({ content: "Back again." });
  };

  const failed = await runTurn(provider, "hello");
  assert.equal(failed.ends, 1);

  await runTurn(provider, "hello again");
  assert.equal(requests[1].messages.filter(emptyAssistant).length, 0);
});

test("an interrupted stream finishes the turn once without an empty reply", async () => {
  const provider = loadProvider(true);
  respond = async (_params, n) => {
    if (n === 1) {
      return (async function* () {
        throw new Error("stream reset");
      })();
    }
    return (async function* () {
      yield { choices: [{ delta: { content: "Back again." } }] };
    })();
  };

  const failed = await runTurn(provider, "hello");
  assert.equal(failed.ends, 1);

  const next = await runTurn(provider, "hello again");
  assert.equal(next.ends, 1);
  assert.equal(next.text, "Back again.");
  assert.equal(requests[1].messages.filter(emptyAssistant).length, 0);
});

test("a rejected streaming request finishes the turn once", async () => {
  const provider = loadProvider(true);
  respond = async () => {
    throw new Error("upstream unavailable");
  };
  const failed = await runTurn(provider, "hello");
  assert.equal(failed.ends, 1);
});

for (const useStream of [true, false]) {
  test(`${useStream ? "streaming" : "non-streaming"} request carries the turn's abort signal`, async () => {
    const provider = loadProvider(useStream);
    const controller = new AbortController();
    respond = async () =>
      useStream
        ? (async function* () {
            yield { choices: [{ delta: { content: "Hi." } }] };
          })()
        : completion({ content: "Hi." });

    const result = await chatTurn.run(controller.signal, () => runTurn(provider, "hello"));
    assert.equal(result.text, "Hi.");
    assert.equal(requestOptions[0].signal, controller.signal);
  });
}

test("an interrupted turn does not run the tools of the reply that was still in flight", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  respond = async () => {
    controller.abort();
    return completion({ content: "", tool_calls: [call("late", "requestyTestSuccess", { i: 0 })] });
  };

  const result = await chatTurn.run(controller.signal, () => runTurn(provider, "do it"));
  assert.equal(result.ends, 1);
  assert.equal(result.text, "");
  assert.deepEqual(toolCalls, []);
  assert.equal(requests.length, 1);
});

test("an interruption during a tool call stops before the next round and keeps the history paired", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  llmFuncMap.requestyTestSlow = async () => {
    controller.abort();
    return "[success]ok";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_1", "requestyTestSlow")] })
      : completion({ content: "Never asked." });

  const interrupted = await chatTurn.run(controller.signal, () => runTurn(provider, "do it"));
  assert.equal(interrupted.ends, 1);
  assert.equal(requests.length, 1);

  await runTurn(provider, "next");
  const history = requests[1].messages;
  const at = history.findIndex((m) => m.tool_calls?.[0]?.id === "call_1");
  assert.ok(at > 0);
  assert.equal(history[at + 1].tool_call_id, "call_1");
});

test("a tool still running when a newer turn starts never leaves an unpaired call in history", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  let finishTool = () => {};
  llmFuncMap.requestyTestDeferred = () =>
    new Promise((resolve) => {
      finishTool = () => resolve("[success]late");
    });
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_slow", "requestyTestDeferred")] })
      : completion({ content: `Reply ${n}.` });

  const first = chatTurn.run(controller.signal, () => runTurn(provider, "slow one"));
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await runTurn(provider, "second");
  finishTool();
  await first;
  await runTurn(provider, "third");

  for (const request of requests.slice(1)) {
    const roles = request.messages.map((m) => m.role);
    // Every tool call is answered right after it, and no result is orphaned.
    request.messages.forEach((m, i) => {
      if (m.tool_calls) assert.equal(request.messages[i + 1]?.tool_call_id, m.tool_calls[0].id);
      if (m.role === "tool") assert.ok(request.messages[i - 1]?.tool_calls || roles[i - 1] === "tool");
    });
  }
  assert.equal(requests[requests.length - 1].messages.some((m) => m.role === "tool"), false);
});
