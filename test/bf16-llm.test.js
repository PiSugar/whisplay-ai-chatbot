const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.BF16_API_KEY = "test-key";
process.env.BF16_LLM_MODEL = "deepseek/deepseek-v4.1-flash-uncensored-fast";
process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";

// Replace the OpenAI client with a scripted one before the provider loads.
const clientOptions = [];
const requests = [];
const requestOptions = [];
let respond = async () => {
  throw new Error("no response scripted");
};
const realOpenAI = require("openai");
require.cache[require.resolve("openai")].exports = {
  ...realOpenAI,
  OpenAI: class {
    constructor(options) {
      clientOptions.push(options);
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
llmFuncMap.bf16TestDirect = async (args) => {
  toolCalls.push(["bf16TestDirect", args]);
  return "[response]Volume set.";
};
llmFuncMap.bf16TestSuccess = async (args) => {
  toolCalls.push(["bf16TestSuccess", args]);
  return "[success]ok";
};

const providerPath = path.join(__dirname, "../dist/cloud-api/bf16/bf16-llm.js");
const loadProvider = (useStream, maxMessages = 0, useImage = false) => {
  process.env.USE_CAPTURED_IMAGE_IN_CHAT = useImage ? "true" : "false";
  process.env.BF16_MAX_MESSAGES_LENGTH = String(maxMessages);
  process.env.BF16_USE_STREAM = useStream ? "true" : "false";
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

const completion = (message, ...rest) => {
  const finishReason =
    rest.length > 0 ? rest[0] : message.tool_calls?.length ? "tool_calls" : "stop";
  const choice = { message: { role: "assistant", ...message } };
  if (finishReason !== undefined) {
    choice.finish_reason = finishReason;
  }
  return { choices: [choice] };
};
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
      ? completion({ content: "", tool_calls: [call("call_1", "bf16TestDirect", { volume: 3 })] })
      : completion({ content: "Done." });

  const first = await runTurn(provider, "set the volume to 3");
  assert.equal(first.ends, 1);
  assert.equal(first.text, "Volume set.");
  assert.deepEqual(toolCalls, [["bf16TestDirect", { volume: 3 }]]);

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
            tool_calls: ids.map((id, i) => call(id, "bf16TestSuccess", { i })),
          })
        : completion({ content: "All done." });

    const result = await runTurn(provider, "do it");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "All done.");
    assert.deepEqual(
      toolCalls,
      ids.map((_, i) => ["bf16TestSuccess", { i }]),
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
  llmFuncMap.bf16TestSlow = async () => {
    // The tool runs past CHAT_HISTORY_RESET_TIME.
    const later = realNow() + 24 * 60 * 60 * 1000;
    Date.now = () => later;
    return "[success]slow ok";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_slow", "bf16TestSlow")] })
      : completion({ content: "Finished." });

  try {
    const result = await runTurn(provider, "run the slow tool");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "Finished.");
  } finally {
    Date.now = realNow;
    delete llmFuncMap.bf16TestSlow;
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
    const imagePath = path.join(os.tmpdir(), `bf16-test-${process.pid}.png`);
    fs.writeFileSync(imagePath, Buffer.from("fake image bytes"));
    const { setPendingCapturedImgForChat } = require("../dist/utils/image");
    const provider = loadProvider(false, maxMessages, true);
    setPendingCapturedImgForChat(imagePath);
    respond = async (_params, n) =>
      n === 1
        ? completion({ content: "", tool_calls: [call("call_img", "bf16TestSuccess")] })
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
              function: { name: "bf16TestSuccess", arguments: '{"volume": 1' },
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
    const toolCall = call("call_late", "bf16TestSuccess", { volume: 9 });
    respond = async (_params, n) => {
      if (n === 1) {
        // The user interrupts while the completion is still pending.
        controller.abort();
        if (!useStream) return completion({ content: "", tool_calls: [toolCall] });
        return (async function* () {
          yield { choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }] };
          yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
        })();
      }
      if (!useStream) return completion({ content: "Hello." });
      return (async function* () {
        yield { choices: [{ delta: { content: "Hello." } }] };
      })();
    };

    const cancelled = await runTurn(provider, "turn it up", controller.signal);
    assert.equal(cancelled.ends, 1);
    assert.deepEqual(toolCalls, []);
    assert.equal(requests.length, 1);
    assert.equal(requestOptions[0]?.signal, controller.signal);

    // The cancelled call is not left in history without a result.
    const next = await runTurn(provider, "hello");
    assert.equal(next.ends, 1);
    assert.equal(next.text, "Hello.");
    assert.equal(requests.length, 2);
    assert.ok(!requests[1].messages.some((m) => m.tool_calls || m.role === "tool"));
  });
}

// Every assistant tool call must be followed directly by one result per call id.
const assertValidToolOrder = (history) => {
  history.forEach((msg, i) => {
    if (msg.role === "tool") {
      let j = i - 1;
      while (history[j]?.role === "tool") j--;
      assert.ok(
        history[j]?.tool_calls?.some((c) => c.id === msg.tool_call_id),
        `tool result ${msg.tool_call_id} does not follow its call`,
      );
    }
    if (!msg.tool_calls) return;
    const ids = msg.tool_calls.map((c) => c.id);
    const results = history.slice(i + 1, i + 1 + ids.length);
    assert.deepEqual(results.map((m) => m.role), ids.map(() => "tool"));
    assert.deepEqual(results.map((m) => m.tool_call_id).sort(), [...ids].sort());
  });
};

for (const useStream of [false, true]) {
  test(`a tool that finishes after its turn was replaced stays out of history (${useStream ? "streaming" : "non-streaming"})`, async () => {
    const provider = loadProvider(useStream);
    let releaseTool = () => {};
    let toolStarted = () => {};
    const started = new Promise((resolve) => { toolStarted = resolve; });
    llmFuncMap.bf16TestBlocked = async () => {
      toolStarted();
      await new Promise((resolve) => { releaseTool = resolve; });
      return "[success]volume changed";
    };
    const toolCall = call("call_blocked", "bf16TestBlocked", { volume: 5 });
    const reply = (content) =>
      useStream
        ? (async function* () { yield { choices: [{ delta: { content } }] }; })()
        : completion({ content });
    respond = async (_params, n) => {
      if (n === 1) {
        if (!useStream) return completion({ content: "", tool_calls: [toolCall] });
        return (async function* () {
          yield { choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }] };
          yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
        })();
      }
      return reply(`Answer ${n}.`);
    };

    try {
      const first = new AbortController();
      const oldTurn = runTurn(provider, "turn it up", first.signal);
      await started;
      // The user interrupts and asks something else while the tool still runs.
      first.abort();
      const next = await runTurn(provider, "what time is it", new AbortController().signal);
      assert.equal(next.text, "Answer 2.");
      // The new request never sees the unfinished call.
      assert.ok(!requests[1].messages.some((m) => m.tool_calls || m.role === "tool"));

      releaseTool();
      const old = await oldTurn;
      assert.equal(old.ends, 1);
      assert.equal(requests.length, 2);

      await runTurn(provider, "thanks");
      const history = requests[2].messages;
      assertValidToolOrder(history);
      assert.ok(!history.some((m) => m.tool_calls || m.role === "tool"));
      assert.deepEqual(history.slice(-3), [
        { role: "user", content: "what time is it" },
        { role: "assistant", content: "Answer 2." },
        { role: "user", content: "thanks" },
      ]);
    } finally {
      delete llmFuncMap.bf16TestBlocked;
    }
  });
}

test("a tool that finishes after its turn was cancelled, before the next turn, is recorded with its result", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  llmFuncMap.bf16TestAbortMidway = async () => {
    controller.abort();
    return "[success]done";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_mid", "bf16TestAbortMidway")] })
      : completion({ content: `Answer ${n}.` });

  try {
    const cancelled = await runTurn(provider, "do it", controller.signal);
    assert.equal(cancelled.ends, 1);
    assert.equal(requests.length, 1);
    await runTurn(provider, "next");
  } finally {
    delete llmFuncMap.bf16TestAbortMidway;
  }
  const history = requests[1].messages;
  assertValidToolOrder(history);
  assert.deepEqual(
    history.map((m) => m.role),
    ["system", "user", "assistant", "tool", "user"],
  );
});

test("restoring a HAT+ conversation applies the message limit to the replayed history", async () => {
  const { createPlusSessionProvider } = require("../dist/cloud-api/plus-sessions");
  const imagePath = path.join(os.tmpdir(), `bf16-switch-${process.pid}.png`);
  fs.writeFileSync(imagePath, Buffer.from("switch image"));
  const { setPendingCapturedImgForChat } = require("../dist/utils/image");
  const sessions = createPlusSessionProvider(loadProvider(false, 1, true));
  respond = async (_params, n) => completion({ content: `Answer ${n}.` });
  const ask = (input) => new Promise((resolve) => {
    sessions.chatWithLLMStream(input, () => {}, resolve);
  });

  const memory = { role: "system", content: "Memory: the user likes cats." };
  try {
    await ask([{ role: "user", content: "old question" }]);
    sessions.conversations.change({ action: "create" });
    await ask([{ role: "user", content: "other conversation" }]);
    sessions.conversations.change({ action: "switch", id: "1" });
    setPendingCapturedImgForChat(imagePath);
    await ask([memory, { role: "user", content: "current question" }]);
  } finally {
    fs.unlinkSync(imagePath);
  }

  const restored = requests[2].messages;
  // The restored dialogue was sent to the provider but trimmed to the limit,
  // keeping the current question, its photo and its memory context.
  assert.deepEqual(restored, [
    requests[0].messages[0],
    memory,
    {
      role: "user",
      content: [
        { type: "text", text: "current question" },
        {
          type: "image_url",
          image_url: { url: `data:image/png;base64,${Buffer.from("switch image").toString("base64")}` },
        },
      ],
    },
  ]);
});

function queueTestPhoto(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bf16-photo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photo = path.join(dir, "photo.png");
  fs.writeFileSync(photo, "test photo");
  require("../dist/utils/image").setPendingCapturedImgForChat(photo);
}

function assertPhotoOnBothRequests(question) {
  assert.equal(requests.length, 2);
  for (const { messages } of requests) {
    const user = messages.find(m => m.role === "user" && Array.isArray(m.content));
    assert.deepEqual(user?.content, [
      { type: "text", text: question },
      { type: "image_url", image_url: { url: "data:image/png;base64,dGVzdCBwaG90bw==" } },
    ]);
  }
}

test("context compaction keeps the current photo with its tool follow-up", async t => {
  const provider = loadProvider(false, 0, true);
  queueTestPhoto(t);
  const context = require("../dist/cloud-api/context-window");
  await context.getModelContextWindow("bf16", process.env.BF16_LLM_MODEL, async () => 8192);
  process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";
  t.after(() => { process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false"; });
  llmFuncMap.bf16LargeResult = async () => "x".repeat(26000);
  t.after(() => { delete llmFuncMap.bf16LargeResult; });
  respond = async (_, n) => n === 1
    ? completion({ tool_calls: [call("large", "bf16LargeResult")] })
    : completion({ content: "Done." });

  await runTurn(provider, "inspect this photo");
  assertPhotoOnBothRequests("inspect this photo");
  assertValidToolOrder(requests[1].messages);
});

test("a cancelled turn resuming after compaction cannot clear the next turn's photo", async t => {
  const provider = loadProvider(false, 0, true);
  const old = new AbortController();
  const compactStarted = Promise.withResolvers();
  const resumeCompact = Promise.withResolvers();
  const requestStarted = Promise.withResolvers();
  const resumeRequest = Promise.withResolvers();
  const context = require("../dist/cloud-api/context-window");
  const compact = t.mock.method(context, "compactMessagesForContextWindow", async () => {});
  compact.mock.mockImplementationOnce(async () => {
    compactStarted.resolve();
    await resumeCompact.promise;
  });
  respond = async (_, n) => {
    if (n > 1) return completion({ content: "Done." });
    requestStarted.resolve();
    await resumeRequest.promise;
    return completion({ tool_calls: [call("photo", "bf16TestSuccess")] });
  };

  const oldTurn = runTurn(provider, "previous question", old.signal);
  await compactStarted.promise;
  old.abort();
  queueTestPhoto(t);
  const newTurn = runTurn(provider, "inspect this photo");
  await requestStarted.promise;
  resumeCompact.resolve();
  await oldTurn;
  resumeRequest.resolve();
  await newTurn;
  assertPhotoOnBothRequests("inspect this photo");
});

test("summaryTextWithLLM returns summary and falls back on error", async () => {
  const provider = loadProvider(false);
  assert.equal(clientOptions.at(-1)?.baseURL, "https://api.bf16.ai/v1");
  respond = async () => completion({ content: "Short summary." });
  assert.equal(await provider.summaryTextWithLLM("long text", "Summarize"), "Short summary.");
  assert.equal(requests[0].stream, false);
  assert.equal(requests[0].model, "deepseek/deepseek-v4.1-flash-uncensored-fast");

  respond = async () => {
    throw new Error("network error");
  };
  assert.equal(await provider.summaryTextWithLLM("original text", "Summarize"), "original text");
});

test("BF16 registers as a builtin LLM plugin and App Studio coding provider", async (t) => {
  const savedModel = process.env.BF16_LLM_MODEL;
  const savedCodingModel = process.env.CODING_LLM_MODEL;
  t.after(() => {
    if (savedModel === undefined) delete process.env.BF16_LLM_MODEL;
    else process.env.BF16_LLM_MODEL = savedModel;
    if (savedCodingModel === undefined) delete process.env.CODING_LLM_MODEL;
    else process.env.CODING_LLM_MODEL = savedCodingModel;
  });

  delete process.env.BF16_LLM_MODEL;
  delete process.env.CODING_LLM_MODEL;

  const { LLMServer } = require("../dist/type");
  assert.equal(LLMServer.bf16, "bf16");

  const { codingModelName, compatibleProviders } = require("../dist/core/app-studio/coding-model-config");
  assert.equal(codingModelName("bf16"), "deepseek/deepseek-v4.1-flash-uncensored-fast");
  assert.deepEqual(compatibleProviders.get("bf16"), ["BF16_API_KEY", "https://api.bf16.ai/v1"]);

  process.env.BF16_LLM_MODEL = "zai-org/glm-5.3-uncensored";
  assert.equal(codingModelName("bf16"), "zai-org/glm-5.3-uncensored");

  const { pluginRegistry } = require("../dist/plugin");
  const activated = pluginRegistry.activatePluginSync("llm", "bf16");
  assert.equal(typeof activated.chatWithLLMStream, "function");
  assert.equal(typeof activated.resetChatHistory, "function");
  assert.equal(typeof activated.summaryTextWithLLM, "function");
});

test("streamed tool fragments run once when confirmed with finish_reason=tool_calls", async () => {
  const provider = loadProvider(true);
  respond = async (_params, n) => {
    if (n === 1) {
      return (async function* () {
        yield {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call_stream_ok",
                type: "function",
                function: { name: "bf16TestSuccess", arguments: '{"volume":' },
              }],
            },
          }],
        };
        yield {
          choices: [{
            delta: {
              tool_calls: [{ index: 0, function: { arguments: " 3}" } }],
            },
          }],
        };
        yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
        yield { choices: [] }; // Optional trailing usage chunk.
      })();
    }
    return (async function* () {
      yield { choices: [{ delta: { content: "Done." }, finish_reason: null }] };
      yield { choices: [{ delta: {}, finish_reason: "stop" }] };
    })();
  };

  const result = await runTurn(provider, "set volume to 3");
  assert.equal(result.ends, 1);
  assert.equal(result.text, "Done.");
  assert.deepEqual(toolCalls, [["bf16TestSuccess", { volume: 3 }]]);
  assertValidToolOrder(requests[1].messages);
});

for (const useStream of [false, true]) {
  const mode = useStream ? "streaming" : "non-streaming";
  for (const reason of ["length", "content_filter", "stop", null, undefined]) {
    for (const [label, rawArgs] of [
      ["valid JSON args", '{"volume": 3}'],
      ["empty args", ""],
      ["malformed JSON args", '{"volume":'],
    ]) {
      test(`${mode} skips tool dispatch without finish_reason=tool_calls (${String(reason)}, ${label})`, async () => {
        const provider = loadProvider(useStream);
        const toolCall = {
          id: "call_trunc",
          type: "function",
          function: { name: "bf16TestSuccess", arguments: rawArgs },
        };
        respond = async (_params, n) => {
          if (n === 1) {
            if (!useStream) {
              return completion({ content: "", tool_calls: [toolCall] }, reason);
            }
            return (async function* () {
              yield {
                choices: [{
                  delta: { tool_calls: [{ index: 0, ...toolCall }] },
                  finish_reason: null,
                }],
              };
              if (reason !== undefined) {
                yield { choices: [{ delta: {}, finish_reason: reason }] };
              }
            })();
          }
          if (!useStream) return completion({ content: "Next reply." });
          return (async function* () {
            yield { choices: [{ delta: { content: "Next reply." } }] };
          })();
        };

        const truncated = await runTurn(provider, "turn it up");
        assert.equal(truncated.ends, 1);
        assert.deepEqual(toolCalls, []);
        assert.equal(requests.length, 1);

        // History remains clean with no dangling tool_calls message.
        const next = await runTurn(provider, "hello");
        assert.equal(next.ends, 1);
        assert.equal(next.text, "Next reply.");
        assert.ok(!requests[1].messages.some((m) => m.tool_calls || m.role === "tool"));
      });
    }
  }
}

for (const useStream of [false, true]) {
  const mode = useStream ? "streaming" : "non-streaming";
  for (const [label, rawArgs] of [
    ["empty string", ""],
    ["whitespace", "   "],
    ["missing arguments", undefined],
    ["malformed JSON", '{"volume": 1'],
    ["JSON null", "null"],
    ["JSON array", "[]"],
  ]) {
    test(`${mode} rejects ${label} tool arguments without running the tool`, async () => {
      const provider = loadProvider(useStream);
      const fn = rawArgs === undefined
        ? { name: "bf16TestSuccess" }
        : { name: "bf16TestSuccess", arguments: rawArgs };
      const toolCall = { id: "call_invalid_args", type: "function", function: fn };
      respond = async (_params, n) => {
        if (n === 1) {
          if (!useStream) {
            return completion({ content: "", tool_calls: [toolCall] }, "tool_calls");
          }
          return (async function* () {
            yield {
              choices: [{
                delta: { tool_calls: [{ index: 0, ...toolCall }] },
                finish_reason: null,
              }],
            };
            yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
          })();
        }
        if (!useStream) return completion({ content: "Please retry." });
        return (async function* () {
          yield { choices: [{ delta: { content: "Please retry." } }] };
        })();
      };

      const result = await runTurn(provider, "increase volume");
      assert.equal(result.ends, 1);
      assert.equal(result.text, "Please retry.");
      assert.deepEqual(toolCalls, []);
      assert.equal(requests.length, 2);
      const toolResult = requests[1].messages.find((m) => m.role === "tool");
      assert.equal(toolResult.tool_call_id, "call_invalid_args");
      assert.match(toolResult.content, /not run/);
    });
  }
}

for (const useStream of [false, true]) {
  const mode = useStream ? "streaming" : "non-streaming";
  test(`${mode} skips incomplete tool calls missing id or name`, async () => {
    const provider = loadProvider(useStream);
    const incomplete = { id: "", type: "function", function: { name: "bf16TestSuccess", arguments: "{}" } };
    respond = async () => {
      if (!useStream) {
        return completion({ content: "", tool_calls: [incomplete] }, "tool_calls");
      }
      return (async function* () {
        yield { choices: [{ delta: { tool_calls: [{ index: 0, ...incomplete }] } }] };
        yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
      })();
    };

    const result = await runTurn(provider, "increase volume");
    assert.equal(result.ends, 1);
    assert.deepEqual(toolCalls, []);
    assert.equal(requests.length, 1);
  });
}

test("aborting after the first five words of a direct tool reply stops further text and ends once", async (t) => {
  const provider = loadProvider(true);
  llmFuncMap.bf16TestDirectLong = async () => {
    toolCalls.push(["bf16TestDirectLong", {}]);
    return "[response]one two three four five six seven eight";
  };
  t.after(() => {
    delete llmFuncMap.bf16TestDirectLong;
  });
  respond = async () => (async function* () {
    yield {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: "call_direct_abort",
            type: "function",
            function: { name: "bf16TestDirectLong", arguments: "{}" },
          }],
        },
      }],
    };
    yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
  })();

  const controller = new AbortController();
  const chunks = [];
  let ends = 0;
  await chatTurn.run(controller.signal, () =>
    provider.chatWithLLMStream(
      [{ role: "user", content: "say a long reply" }],
      (partial) => {
        chunks.push(partial);
        controller.abort();
      },
      () => {
        ends += 1;
      },
    ),
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(chunks, ["one two three four five"]);
  assert.equal(ends, 1);
  assert.equal(requests.length, 1);
});

test("superseding a turn during a direct tool reply suppresses further text and ends once", async (t) => {
  const provider = loadProvider(false);
  llmFuncMap.bf16TestDirectSuperseded = async () => {
    return "[response]one two three four five six seven eight";
  };
  t.after(() => {
    delete llmFuncMap.bf16TestDirectSuperseded;
  });
  respond = async (_params, n) =>
    n === 1
      ? completion({
          content: "",
          tool_calls: [call("call_direct_superseded", "bf16TestDirectSuperseded")],
        })
      : completion({ content: "Fresh reply." });

  const oldChunks = [];
  let oldEnds = 0;
  let nextTurnPromise = null;
  const oldTurn = provider.chatWithLLMStream(
    [{ role: "user", content: "first question" }],
    (partial) => {
      oldChunks.push(partial);
      if (!nextTurnPromise) {
        nextTurnPromise = runTurn(provider, "second question");
      }
    },
    () => {
      oldEnds += 1;
    },
  );

  await oldTurn;
  const nextResult = await nextTurnPromise;
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(oldChunks, ["one two three four five"]);
  assert.equal(oldEnds, 1);
  assert.equal(nextResult.ends, 1);
  assert.equal(nextResult.text, "Fresh reply.");
});
