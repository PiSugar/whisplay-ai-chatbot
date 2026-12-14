const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.ATLARA_API_KEY = "test-key";
process.env.ATLARA_LLM_MODEL = "DeepSeek-V4.1-Flash";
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
const toolCalls = [];
llmFuncMap.atlaraTestDirect = async (args) => {
  toolCalls.push(["atlaraTestDirect", args]);
  return "[response]Volume set.";
};
llmFuncMap.atlaraTestSuccess = async (args) => {
  toolCalls.push(["atlaraTestSuccess", args]);
  return "[success]ok";
};

const providerPath = path.join(__dirname, "../dist/cloud-api/atlara/atlara-llm.js");
const loadProvider = (useStream, maxMessages = 0, useImage = false) => {
  process.env.USE_CAPTURED_IMAGE_IN_CHAT = useImage ? "true" : "false";
  process.env.ATLARA_MAX_MESSAGES_LENGTH = String(maxMessages);
  process.env.ATLARA_USE_STREAM = useStream ? "true" : "false";
  delete require.cache[providerPath];
  const provider = require(providerPath).default;
  provider.resetChatHistory();
  requests.length = 0;
  requestOptions.length = 0;
  toolCalls.length = 0;
  return provider;
};

const { chatTurn } = require("../dist/cloud-api/chat-turn");

const runTurn = async (provider, content, signal) => {
  let ends = 0;
  let text = "";
  const run = () => provider.chatWithLLMStream(
    [{ role: "user", content }],
    (partial) => {
      text += partial;
    },
    () => {
      ends += 1;
    },
  );
  await (signal ? chatTurn.run(signal, run) : run());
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
      ? completion({ content: "", tool_calls: [call("call_1", "atlaraTestDirect", { volume: 3 })] })
      : completion({ content: "Done." });

  const first = await runTurn(provider, "set the volume to 3");
  assert.equal(first.ends, 1);
  assert.deepEqual(toolCalls, [["atlaraTestDirect", { volume: 3 }]]);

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
            tool_calls: ids.map((id, i) => call(id, "atlaraTestSuccess", { i })),
          })
        : completion({ content: "All done." });

    const result = await runTurn(provider, "do it");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "All done.");
    assert.deepEqual(
      toolCalls,
      ids.map((_, i) => ["atlaraTestSuccess", { i }]),
    );
    // The message limit of 1 never trims the current turn's question.
    assert.deepEqual(
      requests[1].messages.map((m) => m.role),
      ["system", "user", "assistant", ...ids.map(() => "tool")],
    );
    const assistant = requests[1].messages[2];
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

test("a timeout during a tool call keeps the assistant call and its result", async () => {
  const provider = loadProvider(false);
  const realNow = Date.now;
  llmFuncMap.atlaraTestSlow = async () => {
    // The tool runs past CHAT_HISTORY_RESET_TIME.
    const later = realNow() + 24 * 60 * 60 * 1000;
    Date.now = () => later;
    return "[success]slow ok";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_slow", "atlaraTestSlow")] })
      : completion({ content: "Finished." });

  try {
    const result = await runTurn(provider, "run the slow tool");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "Finished.");
  } finally {
    Date.now = realNow;
    delete llmFuncMap.atlaraTestSlow;
  }
  const followUp = requests[1].messages;
  assert.deepEqual(
    followUp.map((m) => m.role),
    ["system", "user", "assistant", "tool"],
  );
  assert.equal(followUp[2].tool_calls[0].id, "call_slow");
  assert.equal(followUp[3].tool_call_id, "call_slow");
});

for (const maxMessages of [0, 1]) {
  test(`the captured photo is sent with every request of the turn (message limit ${maxMessages})`, async () => {
    const imagePath = path.join(os.tmpdir(), `atlara-test-${process.pid}.png`);
    fs.writeFileSync(imagePath, Buffer.from("fake image bytes"));
    const { setPendingCapturedImgForChat } = require("../dist/utils/image");
    const provider = loadProvider(false, maxMessages, true);
    setPendingCapturedImgForChat(imagePath);
    respond = async (_params, n) =>
      n === 1
        ? completion({ content: "", tool_calls: [call("call_img", "atlaraTestSuccess")] })
        : completion({ content: "It is a cat." });

    try {
      await runTurn(provider, "what is in the photo");
    } finally {
      fs.unlinkSync(imagePath);
    }
    assert.equal(requests.length, 2);
    // The trim limit must not drop the active turn's question and photo.
    const userContent = (request) => request.messages.find((m) => m.role === "user")?.content;
    const expected = [
      { type: "text", text: "what is in the photo" },
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${Buffer.from("fake image bytes").toString("base64")}` },
      },
    ];
    assert.deepEqual(userContent(requests[0]), expected);
    assert.deepEqual(userContent(requests[1]), expected);
    assert.ok(requests[1].messages.some((m) => m.role === "tool" && m.tool_call_id === "call_img"));
  });
}

test("an earlier turn is still trimmed to the message limit", async () => {
  const provider = loadProvider(false, 1);
  respond = async (_params, n) => completion({ content: `Answer ${n}.` });
  await runTurn(provider, "first question");
  await runTurn(provider, "second question");
  assert.deepEqual(requests[1].messages, [
    requests[0].messages[0],
    { role: "user", content: "second question" },
  ]);
});

test("a tool call with malformed arguments is not run and returns an error", async () => {
  const provider = loadProvider(false);
  respond = async (_params, n) =>
    n === 1
      ? completion({
          content: "",
          tool_calls: [
            {
              id: "call_bad",
              type: "function",
              function: { name: "atlaraTestSuccess", arguments: '{"volume": 1' },
            },
          ],
        })
      : completion({ content: "Sorry, try again." });

  const result = await runTurn(provider, "turn it up");
  assert.equal(result.ends, 1);
  assert.deepEqual(toolCalls, []);
  const toolResult = requests[1].messages.find((m) => m.role === "tool");
  assert.equal(toolResult.tool_call_id, "call_bad");
  assert.match(toolResult.content, /not valid JSON/);
  assert.match(toolResult.content, /not run/);
});

for (const useStream of [false, true]) {
  test(`a tool call that arrives after the turn is cancelled is not run (${useStream ? "streaming" : "non-streaming"})`, async () => {
    const provider = loadProvider(useStream);
    const controller = new AbortController();
    const toolCall = call("call_late", "atlaraTestSuccess", { volume: 9 });
    respond = async (_params, n) => {
      if (n === 1) {
        // The user interrupts while the completion is still pending.
        controller.abort();
        if (!useStream) return completion({ content: "", tool_calls: [toolCall] });
        return (async function* () {
          yield { choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }] };
        })();
      }
      return completion({ content: "Hello." });
    };

    const cancelled = await runTurn(provider, "turn it up", controller.signal);
    assert.equal(cancelled.ends, 1);
    assert.deepEqual(toolCalls, []);
    assert.equal(requests.length, 1);
    assert.equal(requestOptions[0]?.signal, controller.signal);

    // The cancelled call is not left in history without a result.
    await runTurn(provider, "hello");
    assert.equal(requests.length, 2);
    assert.ok(!requests[1].messages.some((m) => m.tool_calls || m.role === "tool"));
  });
}
