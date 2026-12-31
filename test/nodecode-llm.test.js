const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.NODECODE_API_KEY = "test-key";
process.env.NODECODE_LLM_MODEL = "nodecode-cyber-v1";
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
llmFuncMap.nodecodeTestDirect = async (args) => {
  toolCalls.push(["nodecodeTestDirect", args]);
  return "[response]Volume set.";
};
llmFuncMap.nodecodeTestSuccess = async (args) => {
  toolCalls.push(["nodecodeTestSuccess", args]);
  return "[success]ok";
};

const providerPath = path.join(__dirname, "../dist/cloud-api/nodecode/nodecode-llm.js");
const loadProvider = (useStream, maxMessages = 0, useImage = false) => {
  process.env.USE_CAPTURED_IMAGE_IN_CHAT = useImage ? "true" : "false";
  process.env.NODECODE_MAX_MESSAGES_LENGTH = String(maxMessages);
  process.env.NODECODE_USE_STREAM = useStream ? "true" : "false";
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
      ? completion({ content: "", tool_calls: [call("call_1", "nodecodeTestDirect", { volume: 3 })] })
      : completion({ content: "Done." });

  const first = await runTurn(provider, "set the volume to 3");
  assert.equal(first.ends, 1);
  assert.equal(first.text, "Volume set.");
  assert.deepEqual(toolCalls, [["nodecodeTestDirect", { volume: 3 }]]);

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
            tool_calls: ids.map((id, i) => call(id, "nodecodeTestSuccess", { i })),
          })
        : completion({ content: "All done." });

    const result = await runTurn(provider, "do it");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "All done.");
    assert.deepEqual(
      toolCalls,
      ids.map((_, i) => ["nodecodeTestSuccess", { i }]),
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
  llmFuncMap.nodecodeTestSlow = async () => {
    // The tool runs past CHAT_HISTORY_RESET_TIME.
    const later = realNow() + 24 * 60 * 60 * 1000;
    Date.now = () => later;
    return "[success]slow ok";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_slow", "nodecodeTestSlow")] })
      : completion({ content: "Finished." });

  try {
    const result = await runTurn(provider, "run the slow tool");
    assert.equal(result.ends, 1);
    assert.equal(result.text, "Finished.");
  } finally {
    Date.now = realNow;
    delete llmFuncMap.nodecodeTestSlow;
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
    const imagePath = path.join(os.tmpdir(), `nodecode-test-${process.pid}.png`);
    fs.writeFileSync(imagePath, Buffer.from("fake image bytes"));
    const { setPendingCapturedImgForChat } = require("../dist/utils/image");
    const provider = loadProvider(false, maxMessages, true);
    setPendingCapturedImgForChat(imagePath);
    respond = async (_params, n) =>
      n === 1
        ? completion({ content: "", tool_calls: [call("call_img", "nodecodeTestSuccess")] })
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
              function: { name: "nodecodeTestSuccess", arguments: '{"volume": 1' },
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
    const toolCall = call("call_late", "nodecodeTestSuccess", { volume: 9 });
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

for (const useStream of [false, true]) {
  for (const interruption of ["abort", "reset"]) {
    test(`${useStream ? "streaming" : "non-streaming"} text arriving after ${interruption} is discarded`, async () => {
      const provider = loadProvider(useStream);
      const controller = new AbortController();
      const interrupt = () => {
        if (interruption === "abort") controller.abort();
        else provider.resetChatHistory();
      };
      respond = async (_params, n) => {
        if (!useStream) {
          if (n === 1) interrupt();
          return completion({ content: n === 1 ? "Late." : "Fresh." });
        }
        return (async function* () {
          yield { choices: [{ delta: { content: n === 1 ? "On time." : "Fresh." } }] };
          if (n > 1) return;
          interrupt();
          yield { choices: [{ delta: { content: "Late." }, finish_reason: "stop" }] };
        })();
      };

      const result = await runTurn(provider, "first", controller.signal);
      assert.deepEqual(result, { ends: 1, text: useStream ? "On time." : "" });
      assert.equal((await runTurn(provider, "next")).text, "Fresh.");
      assert.ok(!requests[1].messages.some((m) => m.role === "assistant"));
    });
  }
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
    llmFuncMap.nodecodeTestBlocked = async () => {
      toolStarted();
      await new Promise((resolve) => { releaseTool = resolve; });
      return "[success]volume changed";
    };
    const toolCall = call("call_blocked", "nodecodeTestBlocked", { volume: 5 });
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
      delete llmFuncMap.nodecodeTestBlocked;
    }
  });
}

test("a tool that finishes after its turn was cancelled, before the next turn, is recorded with its result", async () => {
  const provider = loadProvider(false);
  const controller = new AbortController();
  llmFuncMap.nodecodeTestAbortMidway = async () => {
    controller.abort();
    return "[success]done";
  };
  respond = async (_params, n) =>
    n === 1
      ? completion({ content: "", tool_calls: [call("call_mid", "nodecodeTestAbortMidway")] })
      : completion({ content: `Answer ${n}.` });

  try {
    const cancelled = await runTurn(provider, "do it", controller.signal);
    assert.equal(cancelled.ends, 1);
    assert.equal(requests.length, 1);
    await runTurn(provider, "next");
  } finally {
    delete llmFuncMap.nodecodeTestAbortMidway;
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
  const imagePath = path.join(os.tmpdir(), `nodecode-switch-${process.pid}.png`);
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodecode-photo-"));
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
  await context.getModelContextWindow("nodecode", process.env.NODECODE_LLM_MODEL, async () => 8192);
  process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";
  t.after(() => { process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false"; });
  llmFuncMap.nodecodeLargeResult = async () => "x".repeat(26000);
  t.after(() => { delete llmFuncMap.nodecodeLargeResult; });
  respond = async (_, n) => n === 1
    ? completion({ tool_calls: [call("large", "nodecodeLargeResult")] })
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
    return completion({ tool_calls: [call("photo", "nodecodeTestSuccess")] });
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

for (const useStream of [false, true]) {
  const mode = useStream ? "streaming" : "non-streaming";
  // One response that carries these tool calls and ends with this reason.
  const toolResponse = (calls, reason = "tool_calls") => {
    if (!useStream) return completion({ content: "", tool_calls: calls }, reason);
    return (async function* () {
      yield { choices: [{ delta: { tool_calls: calls.map((c, index) => ({ index, ...c })) }, finish_reason: null }] };
      if (reason) yield { choices: [{ delta: {}, finish_reason: reason }] };
      yield { choices: [] }; // usage-only chunk
    })();
  };
  const textResponse = (content) =>
    useStream
      ? (async function* () { yield { choices: [{ delta: { content }, finish_reason: "stop" }] }; })()
      : completion({ content });
  const rawCall = (id, name, args) => ({ id, type: "function", function: { name, arguments: args } });

  for (const [label, args, reason] of [
    ["length, complete arguments", '{"volume":3}', "length"],
    ["length, empty arguments", "", "length"],
    ["length, cut arguments", '{"volume":', "length"],
    ["content_filter", '{"volume":3}', "content_filter"],
    ["stop", '{"volume":3}', "stop"],
    ["no finish_reason", '{"volume":3}', null],
  ]) {
    test(`${mode} runs no tool call without a confirmed completion (${label})`, async () => {
      const provider = loadProvider(useStream);
      respond = async (_params, n) =>
        n === 1
          ? toolResponse([rawCall("call_cut", "nodecodeTestSuccess", args)], reason)
          : textResponse("Hello.");

      const result = await runTurn(provider, "turn it up");
      assert.deepEqual(result, { ends: 1, text: "" });
      assert.deepEqual(toolCalls, []);
      assert.equal(requests.length, 1);

      // The unconfirmed call is not left in history.
      assert.deepEqual(await runTurn(provider, "hello"), { ends: 1, text: "Hello." });
      assert.ok(!requests[1].messages.some((m) => m.tool_calls || m.role === "tool"));
    });
  }

  test(`${mode} returns an error instead of running a tool with missing or invalid arguments`, async () => {
    const provider = loadProvider(useStream);
    const bad = ["", "[3]", "null", '"3"', '{"volume": 1'].map((args, i) =>
      rawCall(`call_${i}`, "nodecodeTestSuccess", args));
    respond = async (_params, n) => (n === 1 ? toolResponse(bad) : textResponse("Sorry."));

    const result = await runTurn(provider, "turn it up");
    assert.deepEqual(result, { ends: 1, text: "Sorry." });
    assert.deepEqual(toolCalls, []);
    const results = requests[1].messages.filter((m) => m.role === "tool");
    assert.deepEqual(results.map((m) => m.tool_call_id), bad.map((c) => c.id));
    for (const m of results) assert.match(m.content, /not run/);
  });

  for (const [label, id, name] of [
    ["id", undefined, "nodecodeTestSuccess"],
    ["function name", "call_unnamed", undefined],
  ]) {
    test(`${mode} runs no tool when one of the calls has no ${label}`, async () => {
      const provider = loadProvider(useStream);
      respond = async (_params, n) => {
        assert.equal(n, 1);
        return toolResponse([
          call("call_ok", "nodecodeTestSuccess", { volume: 3 }),
          rawCall(id, name, '{"volume":4}'),
        ]);
      };

      const result = await runTurn(provider, "turn it up");
      assert.deepEqual(result, { ends: 1, text: "" });
      assert.deepEqual(toolCalls, []);
      assert.equal(requests.length, 1);
    });
  }

  for (const interruption of ["abort", "reset"]) {
    test(`${mode} direct tool reply interrupted by ${interruption} emits no more text and ends the turn once`, async () => {
      const provider = loadProvider(useStream);
      const controller = new AbortController();
      llmFuncMap.nodecodeTestLongReply = async () =>
        "[response]one two three four five six seven eight nine ten";
      respond = async (_params, n) => {
        assert.equal(n, 1);
        return toolResponse([call("call_long", "nodecodeTestLongReply")]);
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
            if (interruption === "abort") controller.abort();
            else provider.resetChatHistory();
          },
          () => {
            ends += 1;
          },
        ));
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        delete llmFuncMap.nodecodeTestLongReply;
      }
      assert.deepEqual(chunks, ["one two three four five"]);
      assert.equal(ends, 1);
    });
  }
}

for (const [label, fragments] of [
  ["starting at index 1", [[1]]],
  ["with a gap between indices", [[0], [2]]],
  // Past the last array index, so an array would drop this call silently.
  ["with a valid call and one at index 4294967295", [[0], [4294967295]]],
  ["without an index", [[undefined]]],
  ["with a negative index", [[-1]]],
  ["naming two functions at one index", [[0, "nodecodeTestSuccess", ""], [0]]],
]) {
  test(`streamed tool calls ${label} run no tool and end the turn once`, async () => {
    const provider = loadProvider(true);
    respond = async (_params, n) => (async function* () {
      if (n > 1) {
        yield { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] };
        return;
      }
      for (const [i, [index, name = "nodecodeTestDirect", args = '{"volume":5}']] of fragments.entries()) {
        const fragment = { index, id: `call_${i}`, type: "function", function: { name, arguments: args } };
        yield { choices: [{ delta: { tool_calls: [fragment] }, finish_reason: null }] };
      }
      yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
    })();

    assert.deepEqual(await runTurn(provider, "set the volume"), { ends: 1, text: "" });
    assert.deepEqual(toolCalls, []);
    assert.equal(requests.length, 1);

    // The next turn works, and the dropped calls are not in its history.
    assert.deepEqual(await runTurn(provider, "hello"), { ends: 1, text: "Done." });
    assert.ok(requests[1].messages.every((m) => !m.tool_calls && m.role !== "tool" && !emptyAssistant(m)));
  });
}

for (const useStream of [false, true]) {
  const mode = useStream ? "streaming" : "non-streaming";
  // The first reply calls one tool without arguments, the second answers.
  const respondWithCall = (toolCall) => async (_params, n) => {
    if (!useStream) {
      return n === 1
        ? completion({ content: "", tool_calls: [toolCall] })
        : completion({ content: "Sorry." });
    }
    return (async function* () {
      if (n > 1) {
        yield { choices: [{ delta: { content: "Sorry." }, finish_reason: "stop" }] };
        return;
      }
      yield { choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] }, finish_reason: null }] };
      yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
    })();
  };

  // Every object inherits toString, so it must not count as a registered tool.
  for (const name of ["toString", "nodecodeTestMissing"]) {
    test(`${mode} call of the unregistered tool ${name} returns an error and ends the turn once`, async () => {
      const provider = loadProvider(useStream);
      respond = respondWithCall(call("call_unknown", name));
      assert.deepEqual(await runTurn(provider, "do it"), { ends: 1, text: "Sorry." });
      assert.deepEqual(toolCalls, []);
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1].messages.at(-1), {
        role: "tool",
        content: `Function ${name} not found`,
        tool_call_id: "call_unknown",
      });
    });
  }

  test(`${mode} tool that throws before returning a promise reports the error and ends the turn once`, async () => {
    const provider = loadProvider(useStream);
    llmFuncMap.nodecodeTestThrows = () => {
      throw new Error("sensor offline");
    };
    respond = respondWithCall(call("call_throws", "nodecodeTestThrows"));
    try {
      assert.deepEqual(await runTurn(provider, "read the sensor"), { ends: 1, text: "Sorry." });
    } finally {
      delete llmFuncMap.nodecodeTestThrows;
    }
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].messages.at(-1), {
      role: "tool",
      content: "Error executing function nodecodeTestThrows: sensor offline",
      tool_call_id: "call_throws",
    });
  });
}

test("a call whose arguments arrive in fragments, each with a new id, runs once", async () => {
  const provider = loadProvider(true);
  respond = async (_params, n) => (async function* () {
    if (n > 1) {
      yield { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] };
      return;
    }
    const pieces = [
      { id: "call_a", function: { name: "nodecodeTestSuccess", arguments: "" } },
      { id: "call_b", function: { arguments: '{"volume"' } },
      { id: "call_c", function: { arguments: ":5}" } },
    ];
    for (const piece of pieces) {
      yield { choices: [{ delta: { tool_calls: [{ index: 0, ...piece }] }, finish_reason: null }] };
    }
    yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
  })();

  assert.deepEqual(await runTurn(provider, "set the volume"), { ends: 1, text: "Done." });
  assert.deepEqual(toolCalls, [["nodecodeTestSuccess", { volume: 5 }]]);
  assert.equal(requests[1].messages.at(-1).tool_call_id, "call_a");
});

test("the context window comes from the public model list", async t => {
  // The compaction test above cached a small window for this model.
  delete require.cache[require.resolve("../dist/cloud-api/context-window")];
  const proxy = require("../dist/cloud-api/proxy-fetch");
  const context = require("../dist/cloud-api/context-window");
  const lookups = [];
  // Trimmed from https://api.nodecode.ai/v1/models
  const data = [
    { id: "nodecode-decide-v1", context_length: 32768 },
    { id: "nodecode-cyber-v1", context_length: 1048576 },
  ];
  t.mock.method(proxy, "proxyFetch", async (input, init) => {
    lookups.push([String(input), init?.headers]);
    return Response.json({ data });
  });
  process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";
  t.after(() => {
    process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";
  });
  respond = async () => completion({ content: "ok" });

  const provider = loadProvider(false);
  await provider.chatWithLLMStream([
    { role: "system", content: "context" }, { role: "user", content: "hello" },
  ], () => {}, () => {});
  assert.equal(requests[0].model, "nodecode-cyber-v1");
  assert.equal(await context.getModelContextWindow("nodecode", "nodecode-cyber-v1"), 1048576);
  // The public list is read without the API key.
  assert.deepEqual(lookups, [["https://api.nodecode.ai/v1/models", undefined]]);
});
