const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.TRUSTEDROUTER_API_KEY = "test-key";
process.env.TRUSTEDROUTER_LLM_MODEL = "deepseek/deepseek-v4-flash";
process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";

// Replace the OpenAI client with a scripted one before the provider loads.
const requests = [];
const requestOptions = [];
const clientOptions = [];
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
llmFuncMap.trustedrouterTestDirect = async (args) => {
  toolCalls.push(["trustedrouterTestDirect", args]);
  return "[response]Volume set.";
};
llmFuncMap.trustedrouterTestSuccess = async (args) => {
  toolCalls.push(["trustedrouterTestSuccess", args]);
  return "[success]ok";
};

const providerPath = path.join(__dirname, "../dist/cloud-api/trustedrouter/trustedrouter-llm.js");
const loadProvider = (useStream, maxMessages = 0, useImage = false) => {
  process.env.USE_CAPTURED_IMAGE_IN_CHAT = useImage ? "true" : "false";
  process.env.TRUSTEDROUTER_MAX_MESSAGES_LENGTH = String(maxMessages);
  process.env.TRUSTEDROUTER_USE_STREAM = useStream ? "true" : "false";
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

const completion = (message, finish_reason = message.tool_calls ? "tool_calls" : "stop") => ({
  choices: [{ message: { role: "assistant", ...message }, finish_reason }],
});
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
      ? completion({ content: "", tool_calls: [call("call_1", "trustedrouterTestDirect", { volume: 3 })] })
      : completion({ content: "Done." });

  const first = await runTurn(provider, "set the volume to 3");
  assert.equal(first.ends, 1);
  assert.equal(first.text, "Volume set.");
  assert.deepEqual(toolCalls, [["trustedrouterTestDirect", { volume: 3 }]]);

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
            tool_calls: ids.map((id, i) => call(id, "trustedrouterTestSuccess", { i })),
          })
        : completion({ content: "All done." });

    const result = await runTurn(provider, "do it");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "All done.");
    assert.deepEqual(
      toolCalls,
      ids.map((_, i) => ["trustedrouterTestSuccess", { i }]),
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
  llmFuncMap.trustedrouterTestSlow = async () => {
    // The tool runs past CHAT_HISTORY_RESET_TIME.
    const later = realNow() + 24 * 60 * 60 * 1000;
    Date.now = () => later;
    return "[success]slow ok";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_slow", "trustedrouterTestSlow")] })
      : completion({ content: "Finished." });

  try {
    const result = await runTurn(provider, "run the slow tool");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "Finished.");
  } finally {
    Date.now = realNow;
    delete llmFuncMap.trustedrouterTestSlow;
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
    const imagePath = path.join(os.tmpdir(), `trustedrouter-test-${process.pid}.png`);
    fs.writeFileSync(imagePath, Buffer.from("fake image bytes"));
    const { setPendingCapturedImgForChat } = require("../dist/utils/image");
    const provider = loadProvider(false, maxMessages, true);
    setPendingCapturedImgForChat(imagePath);
    respond = async (_params, n) =>
      n === 1
        ? completion({ content: "", tool_calls: [call("call_img", "trustedrouterTestSuccess")] })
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
              function: { name: "trustedrouterTestSuccess", arguments: '{"volume": 1' },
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
    const toolCall = call("call_late", "trustedrouterTestSuccess", { volume: 9 });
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

for (const interruption of ["abort", "reset"]) {
  test(`non-streaming text arriving after ${interruption} is discarded`, async () => {
    const provider = loadProvider(false);
    const controller = new AbortController();
    respond = async (_params, n) => {
      if (n > 1) return completion({ content: "Fresh." });
      if (interruption === "abort") controller.abort();
      else provider.resetChatHistory();
      return completion({ content: "Late." });
    };

    const result = await runTurn(provider, "first", controller.signal);
    assert.deepEqual(result, { ends: 1, text: "" });
    assert.equal((await runTurn(provider, "next")).text, "Fresh.");
    assert.ok(!requests[1].messages.some(m => m.content === "Late."));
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
    llmFuncMap.trustedrouterTestBlocked = async () => {
      toolStarted();
      await new Promise((resolve) => { releaseTool = resolve; });
      return "[success]volume changed";
    };
    const toolCall = call("call_blocked", "trustedrouterTestBlocked", { volume: 5 });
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
      delete llmFuncMap.trustedrouterTestBlocked;
    }
  });
}

test("a tool that finishes after its turn was cancelled, before the next turn, is recorded with its result", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  llmFuncMap.trustedrouterTestAbortMidway = async () => {
    controller.abort();
    return "[success]done";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_mid", "trustedrouterTestAbortMidway")] })
      : completion({ content: `Answer ${n}.` });

  try {
    const cancelled = await runTurn(provider, "do it", controller.signal);
    assert.equal(cancelled.ends, 1);
    assert.equal(requests.length, 1);
    await runTurn(provider, "next");
  } finally {
    delete llmFuncMap.trustedrouterTestAbortMidway;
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
  const imagePath = path.join(os.tmpdir(), `trustedrouter-switch-${process.pid}.png`);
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trustedrouter-photo-"));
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
  await context.getModelContextWindow("trustedrouter", process.env.TRUSTEDROUTER_LLM_MODEL, async () => 8192);
  process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";
  t.after(() => { process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false"; });
  llmFuncMap.trustedrouterLargeResult = async () => "x".repeat(26000);
  t.after(() => { delete llmFuncMap.trustedrouterLargeResult; });
  respond = async (_, n) => n === 1
    ? completion({ tool_calls: [call("large", "trustedrouterLargeResult")] })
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
    return completion({ tool_calls: [call("photo", "trustedrouterTestSuccess")] });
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

test("chat and coding clients send the app title to TrustedRouter only", () => {
  loadProvider(false);
  const chatClient = clientOptions.at(-1);
  assert.equal(chatClient.baseURL, "https://api.trustedrouter.com/v1");
  assert.deepEqual(chatClient.defaultHeaders, { "X-Title": "Whisplay AI Chatbot" });

  const { compatibleProviders } = require("../dist/core/app-studio/coding-model-config");
  const titled = [...compatibleProviders].filter(([, settings]) => settings[3]);
  assert.deepEqual(titled, [["trustedrouter", [
    "TRUSTEDROUTER_API_KEY", "https://api.trustedrouter.com/v1", undefined, { "X-Title": "Whisplay AI Chatbot" },
  ]]]);
});

test("the context window of any listed model comes from the public model list", async t => {
  const proxy = require("../dist/cloud-api/proxy-fetch");
  const context = require("../dist/cloud-api/context-window");
  const lookups = [];
  // Trimmed from https://api.trustedrouter.com/v1/models
  const data = [
    { id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5", context_length: 1000000, supported_parameters: ["tools", "tool_choice"] },
    { id: "google/gemini-2.5-flash", name: "Gemini 2.5 Flash", context_length: 1048576, supported_parameters: ["tools", "tool_choice"] },
    { id: "z-ai/glm-5.3", name: "Z.ai: GLM 5.3", context_length: 1048576, supported_parameters: ["tools", "tool_choice"] },
  ];
  t.mock.method(proxy, "proxyFetch", async (input, init) => {
    lookups.push([String(input), init?.headers]);
    return Response.json({ data });
  });
  process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";
  t.after(() => {
    process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";
    process.env.TRUSTEDROUTER_LLM_MODEL = "deepseek/deepseek-v4-flash";
  });
  respond = async () => completion({ content: "ok" });

  for (const { id, context_length } of data) {
    process.env.TRUSTEDROUTER_LLM_MODEL = id;
    const provider = loadProvider(false);
    await provider.chatWithLLMStream([
      { role: "system", content: "context" }, { role: "user", content: "hello" },
    ], () => {}, () => {});
    assert.equal(requests[0].model, id);
    assert.equal(await context.getModelContextWindow("trustedrouter", id), context_length);
  }
  // The public list is read without the API key.
  assert.deepEqual(lookups, Array(data.length).fill(["https://api.trustedrouter.com/v1/models", undefined]));
});

for (const useStream of [false, true]) {
  const mode = useStream ? "streaming" : "non-streaming";
  for (const reason of ["length", "content_filter", "stop", null]) {
    test(`${mode} runs no tool call without a confirmed completion (${reason})`, async () => {
      const provider = loadProvider(useStream);
      const toolCall = call("call_cut", "trustedrouterTestSuccess", { volume: 3 });
      respond = async (_params, n) => {
        assert.equal(n, 1);
        if (!useStream) return completion({ content: "", tool_calls: [toolCall] }, reason);
        return (async function* () {
          yield { choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] }, finish_reason: null }] };
          if (reason) yield { choices: [{ delta: {}, finish_reason: reason }] };
          yield { choices: [] }; // usage-only chunk
        })();
      };

      const result = await runTurn(provider, "turn it up");
      assert.equal(result.ends, 1);
      assert.equal(result.text, "");
      assert.deepEqual(toolCalls, []);
      assert.equal(requests.length, 1);

      // The unconfirmed call is not left in history.
      respond = async () => completion({ content: "Hello." });
      await runTurn(provider, "hello");
      assert.ok(!requests[1].messages.some((m) => m.tool_calls || m.role === "tool"));
    });
  }

  test(`${mode} returns an error instead of running a tool with missing or non-object arguments`, async () => {
    const provider = loadProvider(useStream);
    const bad = [
      { id: "call_empty", type: "function", function: { name: "trustedrouterTestSuccess", arguments: "" } },
      { id: "call_list", type: "function", function: { name: "trustedrouterTestSuccess", arguments: "[3]" } },
    ];
    respond = async (_params, n) => {
      if (n > 1) return completion({ content: "Sorry." });
      if (!useStream) return completion({ content: "", tool_calls: bad });
      return (async function* () {
        yield { choices: [{ delta: { tool_calls: bad.map((c, index) => ({ index, ...c })) } }] };
        yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
      })();
    };

    const result = await runTurn(provider, "turn it up");
    assert.equal(result.ends, 1);
    assert.deepEqual(toolCalls, []);
    const results = requests[1].messages.filter((m) => m.role === "tool");
    assert.deepEqual(results.map((m) => m.tool_call_id), ["call_empty", "call_list"]);
    for (const m of results) assert.match(m.content, /not run/);
  });
}

test("an interrupted direct tool reply emits no more text and ends the turn once", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  llmFuncMap.trustedrouterTestLongReply = async () =>
    "[response]one two three four five six seven eight nine ten";
  respond = async (_params, n) => {
    assert.equal(n, 1);
    return completion({ content: "", tool_calls: [call("call_long", "trustedrouterTestLongReply")] });
  };

  let ends = 0;
  const chunks = [];
  try {
    await chatTurn.run(controller.signal, () => provider.chatWithLLMStream(
      [{ role: "user", content: "tell me" }],
      (partial) => {
        if (!partial) return;
        chunks.push(partial);
        // The user interrupts after the first five words.
        controller.abort();
      },
      () => {
        ends += 1;
      },
    ));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    delete llmFuncMap.trustedrouterTestLongReply;
  }
  assert.deepEqual(chunks, ["one two three four five"]);
  assert.equal(ends, 1);
});

for (const [label, indices] of [
  ["starting at index 1", [1]],
  ["with a gap between indices", [0, 2]],
  ["without an index", [undefined]],
  ["with a negative index", [-1]],
]) {
  test(`streamed tool calls ${label} run no tool and end the turn once`, async () => {
    const provider = loadProvider(true);
    respond = async (_, n) => (async function* () {
      if (n === 1) {
        for (const index of indices) {
          yield { choices: [{ delta: { tool_calls: [{ index, ...call(`call_${index}`, "trustedrouterTestDirect", { volume: 5 }) }] }, finish_reason: null }] };
        }
        yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
      } else {
        yield { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] };
      }
    })();

    const { ends } = await runTurn(provider, "set the volume");
    assert.equal(toolCalls.length, 0);
    assert.equal(ends, 1);
    assert.equal(requests.length, 1);

    // The next turn works, and the dropped calls are not in its history.
    const next = await runTurn(provider, "hello");
    assert.equal(next.text, "Done.");
    assert.equal(next.ends, 1);
    assert.ok(requests[1].messages.every((msg) => !msg.tool_calls && msg.role !== "tool" && !emptyAssistant(msg)));
  });
}
