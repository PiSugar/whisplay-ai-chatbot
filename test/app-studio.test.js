const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { AppStudio, AppOutputError, appIconChoices } = require("../dist/core/app-studio/studio");

const device = { camera: true, battery: false, browserAudio: false };
const publish = (title, html) => ({ action: "publishApp", title, html, reply: "Built it." });

function tempApps(t) {
  const root = mkdtempSync(path.join(tmpdir(), "whisplay-app-tests-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("app studio keeps the published revision and app-specific conversation between restarts", async t => {
  const root = tempApps(t);
  const id = randomUUID();
  const html = "<!doctype html><title>Counter</title>";
  const studio = new AppStudio("mock", root, () => async (system, messages) => {
    assert.match(system, /Whisplay HAT Plus/);
    assert.deepEqual(messages, [{ role: "user", content: "Build a counter" }]);
    return publish("Counter", html);
  });
  const generationSteps = [];
  const outcome = await studio.generate(
    id, "Build a counter", device, new AbortController().signal, step => generationSteps.push(step), {},
  );
  assert.equal(outcome, "published");
  assert.deepEqual(generationSteps, ["preparing", "generating", "reading_response", "creating_file", "validating", "publishing"]);

  const reopened = new AppStudio("mock", root, () => async (system, messages) => {
    assert.match(system, /<!doctype html><title>Counter<\/title>/);
    assert.equal(messages[0].content, "Build a counter");
    assert.equal(messages.at(-1).content, "Change the color");
    return publish("Broken update", "This is not an HTML document.");
  });
  const invalidSteps = [];
  await assert.rejects(
    reopened.generate(id, "Change the color", device, new AbortController().signal, step => invalidSteps.push(step)),
    /complete HTML app/,
  );
  assert.deepEqual(invalidSteps, ["preparing", "reviewing", "generating", "reading_response", "editing_file", "validating"]);

  const persisted = new AppStudio("mock", root);
  assert.equal(persisted.html(id), html);
  assert.equal(persisted.session(id).revision, 1);
  assert.equal(persisted.session(id).title, "Counter");
  assert.equal(persisted.session(id).messages.at(-1).content, "Change the color");
  assert.deepEqual(persisted.session(id).messages[1].build, { revision: 1, steps: generationSteps });
});

test("concurrent and canceled requests cannot publish over an app build", async t => {
  const id = randomUUID();
  const controller = new AbortController();
  let finishModel;
  const modelResult = new Promise(resolve => { finishModel = resolve; });
  let modelStarted;
  const started = new Promise(resolve => { modelStarted = resolve; });
  const studio = new AppStudio("mock", tempApps(t), () => () => {
    modelStarted();
    return modelResult;
  });
  const request = studio.generate(id, "Build a timer", device, controller.signal, () => {}, {});
  await started;
  await assert.rejects(studio.generate(id, "Duplicate", device, controller.signal, () => {}), /already being generated/);
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
  finishModel(publish("Timer", "<!doctype html><title>Timer</title>"));
  assert.equal(studio.html(id), "");
  assert.equal(studio.session(id).revision, 0);
  assert.equal(studio.session(id).busy, false);
});

test("Ollama app coding requests tool calls with thinking disabled", async t => {
  const { createCodingModel } = require("../dist/core/app-studio/coding-model");
  const signal = new AbortController().signal;
  const savedEnv = {
    OLLAMA_ENDPOINT: process.env.OLLAMA_ENDPOINT,
    OLLAMA_MODEL: process.env.OLLAMA_MODEL,
    CODING_LLM_MODEL: process.env.CODING_LLM_MODEL,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.OLLAMA_ENDPOINT = "http://127.0.0.1:11434/";
  process.env.OLLAMA_MODEL = "model-for-chat";
  process.env.CODING_LLM_MODEL = "model-for-apps";
  const studio = new AppStudio("ollama", tempApps(t));
  assert.deepEqual(studio.codingInfo(), { provider: "ollama", model: "model-for-apps" });
  const request = t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, "http://127.0.0.1:11434/api/chat");
    assert.equal(options.signal, signal);
    const body = JSON.parse(options.body);
    assert.equal(body.stream, false);
    assert.equal(body.model, studio.codingInfo().model);
    assert.equal(body.format, undefined);
    assert.equal(body.tools[0].function.name, "submit_app_action");
    assert.equal(body.think, false);
    assert.deepEqual(body.messages, [
      { role: "system", content: "Create apps" },
      { role: "user", content: "Build a timer" },
    ]);
    return Response.json({ message: { tool_calls: [{ function: {
      name: "submit_app_action", arguments: { action: "reply", reply: "How long?" },
    } }] } });
  });
  const model = createCodingModel("ollama");
  assert.deepEqual(await model("Create apps", [{ role: "user", content: "Build a timer" }], signal, "action"),
    { action: "reply", reply: "How long?" });
  assert.equal(request.mock.callCount(), 1);
});


test("app settings and deletion persist while untouched drafts stay off disk", async t => {
  const root = tempApps(t);
  const id = randomUUID();
  const signal = new AbortController().signal;
  const icon = { symbol: "star", color: "violet" };
  const studio = new AppStudio("mock", root, () => async () => publish("Suggested", "<!doctype html><title>Example</title>"));

  studio.assertReady(id, {});
  await assert.rejects(studio.generate(id, "   ", device, signal, () => {}, {}), /Enter a request/);
  assert.deepEqual(new AppStudio("mock", root).list(), []);

  await studio.generate(id, "Build a counter", device, signal, () => {}, { title: "My counter", icon });
  assert.equal(studio.session(id).title, "My counter");
  assert.throws(() => studio.saveSettings(id, { title: "Bad", icon: { symbol: "star", color: "unknown" } }), /select an icon/i);
  studio.saveSettings(id, { title: "Renamed", icon: { symbol: "heart", color: "rose" } });
  await studio.generate(id, "Change the counter", device, signal, () => {});
  const reloaded = new AppStudio("mock", root);
  assert.equal(reloaded.session(id).title, "Renamed");
  assert.deepEqual(reloaded.list()[0].icon, { symbol: "heart", color: "rose" });
  assert.equal(reloaded.session(id).messages.length, 4);

  reloaded.delete(id);
  reloaded.delete(id);
  assert.throws(() => reloaded.delete("../.env"), /Invalid app ID/);
  const deleted = new AppStudio("mock", root);
  assert.deepEqual(deleted.list(), []);
  assert.equal(deleted.html(id), undefined);
  await assert.rejects(deleted.generate(id, "Stale edit", device, signal, () => {}), /App session not found/);
});


test("the first request names an app even when the coding model asks a question", async t => {
  const root = tempApps(t);
  const id = randomUUID();
  const fallbackId = randomUUID();
  const signal = new AbortController().signal;
  let titleRequests = 0;
  const studio = new AppStudio("mock", root, () => async (system, messages) => {
    if (system.startsWith("Invent a short app title")) {
      titleRequests += 1;
      assert.deepEqual(messages, [{ role: "user", content: "Create a Color   picker. Ask me which theme first." }]);
      return {title:"Palette Studio"};
    }
    switch (messages.at(-1).content) {
      case "做一个厨房计时器":
        return {action:"reply",title:"厨房计时器",reply:"需要几个计时器？"};
      case "一个就行":
        return publish("Alternate title", "<!doctype html><title>Timer</title>");
      default:
        return {action:"reply",reply:"Which color?"};
    }
  });

  assert.equal(await studio.generate(id, "做一个厨房计时器", device, signal, () => {}, {}), "reply");
  assert.equal(studio.session(id).revision, 0);
  const defaultIcon = studio.session(id).icon;
  assert.equal(defaultIcon.symbol, "initial");
  assert.ok(Object.hasOwn(appIconChoices.colors, defaultIcon.color));
  assert.equal(new AppStudio("mock", root).list()[0].title, "厨房计时器");
  await studio.generate(id, "一个就行", device, signal, () => {});
  assert.equal(studio.session(id).title, "厨房计时器");
  assert.deepEqual(new AppStudio("mock", root).session(id).icon, defaultIcon);

  await studio.generate(fallbackId, "Create a Color   picker. Ask me which theme first.", device, signal, () => {}, {});
  assert.equal(studio.session(fallbackId).title, "Palette Studio");
  assert.equal(titleRequests, 1);
});

test("app generation retries unanswered requests without duplicating the conversation", async t => {
  const root = tempApps(t);
  const id = randomUUID();
  const signal = new AbortController().signal;
  const html = '<!doctype html><title>Counter</title><script>const data = { count: 0 };</script>';
  const outputs = ["Plain HTML instead of an app action", undefined, undefined, undefined, publish("Counter", html)];
  const makeModel = () => async (_, messages) => {
    assert.deepEqual(messages, [{ role: "user", content: "Build a counter" }]);
    return outputs.shift();
  };
  const initial = new AppStudio("mock", root, makeModel);
  await assert.rejects(initial.generate(id, "Build a counter", device, signal, () => {}, {}), /app action.*Tap Retry/);
  const reopened = new AppStudio("mock", root, makeModel);
  await assert.rejects(reopened.generate(id, undefined, device, signal, () => {}), /app action.*Tap Retry/);
  assert.equal(reopened.session(id).messages.length, 1);
  assert.equal(await reopened.generate(id, undefined, device, signal, () => {}), "published");
  assert.equal(reopened.html(id), html);
  assert.deepEqual(reopened.session(id).messages.map(message => message.role), ["user", "assistant"]);
  await assert.rejects(reopened.generate(id, undefined, device, signal, () => {}), /no unanswered request/);
});

test("DeepSeek uses forced tools for builds and recovery and rejects prose-only completions", async t => {
  const deepseekModule = require("../dist/cloud-api/deepseek/deepseek");
  const old = { deepseek: deepseekModule.deepseek, deepseekBaseUrl: deepseekModule.deepseekBaseUrl };
  t.after(() => Object.assign(deepseekModule, old));
  const requests = [];
  const signal = new AbortController().signal;
  let finishReason = "stop";
  let includeToolCall = true;
  deepseekModule.deepseek = { chat: { completions: {
    create: async (body, options) => {
      assert.equal(options.signal, signal);
      requests.push(body);
      const name = body.tools[0].function.name;
      const content = name === "submit_app_title" ? '{"title":"Timer"}' : '{"action":"reply","reply":"What color?"}';
      const message = body.tools && includeToolCall ? {
        content: "I updated it.",
        tool_calls: [{ type: "function", function: { name, arguments: content } }],
      } : { content: body.tools ? "I updated it." : content };
      return { choices: [{ finish_reason: finishReason, message }] };
    },
  } } };
  deepseekModule.deepseekBaseUrl = "https://api.deepseek.com";
  const { createCodingModel } = require("../dist/core/app-studio/coding-model");
  const model = createCodingModel("deepseek");
  const messages = [{ role: "user", content: "Build a timer" }];
  assert.deepEqual(await model("Return app action", messages, signal, "action"), { action: "reply", reply: "What color?" });
  assert.deepEqual(requests[0].thinking, { type: "disabled" });
  assert.equal(requests[0].max_tokens, 16_384);
  assert.deepEqual(requests[0].tool_choice, { type: "function", function: { name: "submit_app_action" } });
  await model("Return HTML", messages, signal, "full");
  assert.equal(requests[1].max_tokens, 65_536);
  assert.deepEqual(requests[1].tool_choice, requests[0].tool_choice);
  assert.deepEqual(await model("Name the app", messages, signal, "title"), { title: "Timer" });
  assert.equal(requests[2].tools[0].function.name, "submit_app_title");
  assert.equal(requests[2].max_tokens, 512);
  includeToolCall = false;
  await assert.rejects(model("Return edits", messages, signal, "action"), /did not submit the required tool call/);
  finishReason = "length";
  await assert.rejects(model("Return app action", messages, signal, "action"), /response was cut off/);
  assert.equal(requests.length, 5);
  assert.ok(requests.every(body => body.response_format === undefined));

  finishReason = "stop";
  includeToolCall = true;
  deepseekModule.deepseekBaseUrl = "https://gateway.example";
  await createCodingModel("deepseek")("Gateway prompt", messages, signal, "action");
  assert.equal(requests[5].tools[0].function.name, "submit_app_action");
  assert.equal(requests[5].response_format, undefined);
});

test("only the running app's WebSocket can control app hardware, and disconnect releases it", async () => {
  const { EventEmitter } = require("node:events");
  const Router = require("@koa/router");
  const { AppStudioWeb } = require("../dist/device/app-studio-web");
  const colors = [];
  let deliverSample;
  let stopped = 0;
  const tones = [];
  let stoppedTone = false;
  const server = new AppStudioWeb(new Router(), {
    startVoice() { assert.fail("unexpected recording"); },
    device: () => device,
    hardware: {
      canAcquire: () => true,
      capabilities: () => ({ led: true, button: true, gyroscope: true, magnetometer: true, speaker: true }),
      setLed: color => colors.push(color),
      startSensors(send) {
        deliverSample = send;
        return () => { stopped += 1; };
      },
      playTone(tone) {
        tones.push(tone);
        return () => { stoppedTone = true; };
      },
    },
  });
  server.studio = { package: id => id === "example" ? { id, revision: 1, html: "<!doctype html>", files: {} } : undefined };
  const browser = () => Object.assign(new EventEmitter(), {
    readyState: 1,
    messages: [],
    send(raw) { this.messages.push(JSON.parse(raw)); },
  });
  const owner = browser();
  const other = browser();
  const localRequest = {
    socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "localhost:17881", origin: "http://localhost:17881" },
  };
  server.addClient(owner, localRequest);
  server.addClient(other, localRequest);
  const send = (socket, type, fields) => server.handle(socket, { type, id: "example", ...fields });
  send(owner, "studio_runtime_open");
  send(other, "studio_runtime_open");
  assert.equal(owner.messages[0].type, "studio_runtime_opened");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(other.messages[0].error, /busy/);
  send(other, "studio_hardware", { action: "led", color: "#cc0000" });
  send(owner, "studio_hardware", { action: "led", color: "#33aabb" });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(colors, ["#000000", "#33aabb"]);
  assert.equal(server.forwardButton(true), true);
  assert.deepEqual(owner.messages.at(-1).payload, { event: "button", pressed: true });

  send(owner, "studio_hardware", { action: "info" });
  const ready = owner.messages.at(-1).payload;
  assert.equal(ready.event, "ready");
  assert.equal(ready.capabilities.speaker, true);
  assert.equal(ready.speaker, true);
  assert.equal(ready.button, ready.capabilities.button);
  send(owner, "studio_hardware", { action: "start_sensors" });
  deliverSample({ gyroscope: { x: 1, y: 2, z: 3 }, magnetometer: null });
  assert.equal(owner.messages.at(-1).payload.event, "sensors");
  const tone = { action: "tone", frequency: 660, durationMs: 160 };
  send(other, "studio_hardware", tone);
  send(owner, "studio_hardware", { ...tone, durationMs: 501 });
  assert.deepEqual(tones, []);
  send(owner, "studio_hardware", tone);
  send(owner, "studio_hardware", tone);
  assert.deepEqual(tones, [{ frequency: 660, endFrequency: 660, durationMs: 160 }]);
  owner.emit("close");
  assert.equal(stopped, 1);
  assert.equal(stoppedTone, true);
  assert.equal(colors.at(-1), null);
  assert.equal(server.forwardButton(false), false);
  assert.equal(other.messages.length, 1);
});

test("only a local kiosk can change chat voice availability", () => {
  const { EventEmitter } = require("node:events");
  const Router = require("@koa/router");
  const { AppStudioWeb } = require("../dist/device/app-studio-web");
  const activeStates = [];
  const server = new AppStudioWeb(new Router(), {
    device: () => device,
    onChatActiveChange: active => activeStates.push(active),
  });
  const local = new EventEmitter();
  const remote = new EventEmitter();
  const headers = { host: "localhost:17881", origin: "http://localhost:17881" };
  server.addClient(local, { socket: { remoteAddress: "127.0.0.1" }, headers });
  server.addClient(remote, { socket: { remoteAddress: "192.168.0.5" }, headers });

  const setActive = (socket, active) => server.handle(socket, { type: "studio_chat_active", active });
  setActive(remote, false);
  setActive(local, "false");
  setActive(local, false);
  setActive(local, true);
  local.emit("close");
  setActive(local, false);
  assert.deepEqual(activeStates, [false, true]);
});


test("a failed title request leaves the app content available", async t => {
  const id = randomUUID();
  const html = "<!doctype html><title>Timer</title>";
  const studio = new AppStudio("mock", tempApps(t), () => async system => {
    if (system.startsWith("Invent a short app title")) throw new Error("No model response");
    return { action: "publishApp", html, reply: "Built it." };
  });
  const steps = [];
  assert.equal(await studio.generate(id, "Build a timer", device, new AbortController().signal,
    step => steps.push(step), {}), "published");
  assert.deepEqual(steps, ["preparing", "generating", "reading_response", "creating_file", "validating", "naming", "publishing"]);
  assert.equal(studio.session(id).title, "New app");
  assert.equal(studio.html(id), html);
});

test("DeepSeek can recover an empty edit as a complete HTML document", async t => {
  const id = randomUUID();
  const signal = new AbortController().signal;
  const oldHtml = "<!doctype html><html><title>Snake</title><body>Game</body></html>";
  const newHtml = "<!doctype html><html><title>Snake</title><body>Game with sound</body></html>";
  const stages = [];
  const formats = [];
  const studio = new AppStudio("deepseek", tempApps(t), () => async (system, messages, _, format) => {
    formats.push(format);
    if (formats.length === 1) return publish("Snake", oldHtml);
    assert.match(system, /<body>Game<\/body>/);
    assert.equal(messages.at(-1).content, "Fix the sound");
    if (formats.length === 2) throw new AppOutputError("invalid_action", "Missing tool call");
    assert.equal(format, "full");
    return publish("Snake", newHtml);
  });
  await studio.generate(id, "Build a snake game", device, signal, () => {}, {});
  await studio.generate(id, "Fix the sound", device, signal, stage => stages.push(stage));
  assert.deepEqual(formats, ["action", "action", "full"]);
  assert.deepEqual(stages, ["preparing", "reviewing", "generating", "recovering", "reading_response", "editing_file", "validating", "publishing"]);
  assert.equal(studio.html(id), newHtml);
  assert.equal(studio.session(id).revision, 2);
  assert.equal(studio.session(id).messages.filter(m => m.content === "Fix the sound").length, 1);
});

test("DeepSeek leaves the existing app usable when its single recovery attempt is also empty", async t => {
  const id = randomUUID();
  const signal = new AbortController().signal;
  let calls = 0;
  const html = "<!doctype html><html><title>Snake</title></html>";
  const studio = new AppStudio("deepseek", tempApps(t), () => async () => ++calls === 1 ? publish("Snake", html) : " ");
  await studio.generate(id, "Build Snake", device, signal, () => {}, {});
  await assert.rejects(studio.generate(id, "Fix the sound", device, signal, () => {}), /could not be read/);
  assert.equal(calls, 3);
  assert.equal(studio.html(id), html);
  assert.equal(studio.session(id).revision, 1);
  assert.equal(studio.session(id).messages.at(-1).content, "Fix the sound");
});

test("DeepSeek recovers malformed, truncated, and nonmatching tool calls", async t => {
  const html = "<!doctype html><html><title>Timer</title><body>Old</body></html>";
  const updated = html.replace("Old", "New");
  const failures = ["{broken", new AppOutputError("truncated", "cut off"), {
    action: "editApp", reply: "Updated.", edits: [
      { oldText: "Old", newText: "partial" }, { oldText: "missing", newText: "ignored" },
    ],
  }];
  for (const primary of failures) {
    const id = randomUUID();
    const formats = [];
    const studio = new AppStudio("deepseek", tempApps(t), () => async (system, _, _signal, format) => {
      formats.push(format);
      if (formats.length === 1) return publish("Timer", html);
      if (format === "full") {
        assert.match(system, /complete publishApp action/);
        return publish("Timer", updated);
      }
      if (primary instanceof Error) throw primary;
      return primary;
    });
    const signal = new AbortController().signal;
    await studio.generate(id, "Build a timer", device, signal, () => {}, {});
    await studio.generate(id, "Change the label", device, signal, () => {});
    assert.deepEqual(formats, ["action", "action", "full"]);
    assert.equal(studio.html(id), updated);
    assert.equal(studio.session(id).revision, 2);
  }
});

test("DeepSeek applies exact edits without resending unanswered requests", async t => {
  const id = randomUUID();
  const html = "<!doctype html><html><title>Timer</title><body>Old</body></html>";
  let calls = 0;
  const studio = new AppStudio("deepseek", tempApps(t), () => async (system, messages) => {
    if (++calls === 1) return publish("Timer", html);
    if (calls < 4) return "";
    assert.match(system, /editApp/);
    assert.deepEqual(messages.map(message => message.content), ["Build a timer", "Built it.", "Change the label"]);
    return { action: "editApp", reply: "Updated.", edits: [{ oldText: "Old", newText: "New" }] };
  });
  const signal = new AbortController().signal;
  await studio.generate(id, "Build a timer", device, signal, () => {}, {});
  await assert.rejects(studio.generate(id, "Abandoned request", device, signal, () => {}), /could not be read/);
  await studio.generate(id, "Change the label", device, signal, () => {});
  assert.equal(studio.html(id), html.replace("Old", "New"));
  assert.equal(calls, 4);
  assert.ok(studio.session(id).messages.some(message => message.content === "Abandoned request"));
});

test("app packages persist and accept atomic file edits", async t => {
  const root = tempApps(t);
  const id = randomUUID();
  const signal = new AbortController().signal;
  const html = '<!doctype html><script type="module" src="src/main.js"></script>';
  const outputs = [
    { action: "publishApp", title: "Counter", reply: "Done", html,
      files: { "src/main.js": "export const count = 1;", "styles.css": "body { color: red; }" } },
    { action: "editApp", reply: "Updated", edits: [{ file: "src/main.js", oldText: "count = 1", newText: "count = 2" }] },
    { action: "publishApp", reply: "Invalid", html, files: { "../escape.js": "unexpected" } },
  ];
  const studio = new AppStudio("mock", root, () => async () => outputs.shift());
  await studio.generate(id, "Build an app", device, signal, () => {}, {});
  const first = studio.package(id);
  await studio.generate(id, "Update the count", device, signal, () => {});
  assert.equal(first.files["src/main.js"], "export const count = 1;");
  assert.deepEqual(new AppStudio("mock", root).package(id), { id, mode: "web", revision: 2, html, files: {
    "src/main.js": "export const count = 2;", "styles.css": "body { color: red; }",
  } });
  assert.equal(studio.session(id).files, undefined);
  await assert.rejects(studio.generate(id, "Invalid path", device, signal, () => {}), /could not be read/);
  assert.equal(studio.package(id).revision, 2);
});

test("app backend keeps per-launch state, receives CPU and memory data, and interrupts runaway code", async () => {
  const { AppBackend } = require("../dist/device/app-backend");
  const source = `let count = 0;
    globalThis.appBackend = {
      onStart() { count = 1; },
      handleRequest(method, params, system) {
        if (method === "runaway") while (true) {}
        return { count: count++, value: params.value, memory: system.memory,
          cpuModel: system.cpuModel, loadavg: system.loadavg, requireType: typeof require };
      },
      onStop() {}
    };`;
  const backend = await AppBackend.start(source);
  try {
    const first = backend.request("stats", { value: 8 });
    assert.equal(first.count, 1);
    assert.equal(first.value, 8);
    assert.equal(first.requireType, "undefined");
    assert.ok(first.cpuModel === null || (typeof first.cpuModel === "string" && first.cpuModel.length > 0));
    assert.equal(first.loadavg.length, 3);
    assert.ok(first.loadavg.every(load => Number.isFinite(load) && load >= 0));
    assert.ok(first.memory.total > 0);
    assert.equal(first.memory.available + first.memory.used, first.memory.total);
    assert.equal(backend.request("stats", {}).count, 2);
    assert.throws(() => backend.request("runaway"), /execution limit/);
  } finally {
    backend.close();
  }
  const reopened = await AppBackend.start(source);
  try {
    assert.equal(reopened.request("stats", {}).count, 1);
  } finally {
    reopened.close();
  }
});

test("system telemetry calculates total and per-core CPU utilization from counter deltas", t => {
  const os = require("node:os");
  const { performance } = require("node:perf_hooks");
  const { appSystemInfo } = require("../dist/device/app-system-info");
  let now = performance.now() + 1000;
  let processors = [];
  const cpu = (user, idle) => ({ model: "test", times: { user, idle, nice: 0, sys: 0, irq: 0 } });
  t.mock.method(os, "cpus", () => processors);
  t.mock.method(performance, "now", () => now);

  appSystemInfo();
  processors = [cpu(100, 900), cpu(100, 900)];
  assert.deepEqual(appSystemInfo().cpuCorePercents, [null, null]);
  processors = [cpu(120, 980), cpu(250, 950)];
  now += 100;
  assert.equal(appSystemInfo().cpuPercent, null);
  now += 900;
  const system = appSystemInfo();
  assert.deepEqual(system.cpuCorePercents, [20, 75]);
  assert.ok(Math.abs(system.cpuPercent - 100 * 170 / 300) < 1e-9);

  processors = [cpu(0, 0), cpu(250, 950)];
  now += 1000;
  assert.deepEqual(appSystemInfo().cpuCorePercents, [null, null]);
});

test("PiSugar battery telemetry recognizes installed models and reaches the coding prompt", async t => {
  const { readPiSugarPowerSupply } = require("../dist/device/battery");
  const root = tempApps(t);
  const battery = path.join(root, "BAT0");
  mkdirSync(battery);
  const set = (key, value) => writeFileSync(path.join(battery, key), value);
  set("model_name", "Generic laptop battery");
  assert.equal(readPiSugarPowerSupply(root), null);
  set("model_name", "PiSugar 2 Pro\n");
  set("present", "1\n");
  set("capacity", "71\n");
  set("status", "Charging\n");
  assert.deepEqual(readPiSugarPowerSupply(root), { model: "PiSugar 2 Pro", level: 71, charging: true });

  set("model_name", "PiSugar 3");
  set("status", "Full");
  const piSugarBattery = readPiSugarPowerSupply(root);
  assert.deepEqual(piSugarBattery, { model: "PiSugar 3", level: 71, charging: false });
  const studio = new AppStudio("mock", tempApps(t), () => async system => {
    assert.match(system, /"piSugarBattery":\{"model":"PiSugar 3","level":71,"charging":false\}/);
    return publish("Battery meter", "<!doctype html><title>Battery meter</title>");
  });
  await studio.generate(randomUUID(), "Build a battery meter", { ...device, battery: true, piSugarBattery },
    new AbortController().signal, () => {}, {});

  set("status", "Unknown");
  assert.equal(readPiSugarPowerSupply(root).charging, null);
  set("present", "0");
  assert.equal(readPiSugarPowerSupply(root), null);
});

test("skill builds can load the device API before publishing", async t => {
  const id = randomUUID();
  const html = "<!doctype html><title>Battery</title>";
  const studio = new AppStudio("mock", tempApps(t), () => async (system, messages, _, kind, mode) => {
    assert.equal(mode, "skill");
    assert.equal(kind, "action");
    assert.doesNotMatch(system, /system\.cpuCorePercents/);
    if (messages.length === 1) return { action: "readDeviceApi" };
    assert.match(messages.at(-1).content, /system\.cpuCorePercents/);
    return publish("Battery", html);
  });
  await studio.generate(id, "Show battery status", device, new AbortController().signal, () => {}, {});
  assert.equal(studio.html(id), html);
  assert.deepEqual(studio.session(id).messages.map(msg => msg.role), ["user", "assistant"]);
});

test("Ollama long-prompt builds require tool calls for recovery and naming", async t => {
  const id = randomUUID();
  const html = "<!doctype html><title>Clock</title>";
  const saved = { CODING_LLM_MODE: process.env.CODING_LLM_MODE, OLLAMA_ENDPOINT: process.env.OLLAMA_ENDPOINT };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.CODING_LLM_MODE = "prompt";
  process.env.OLLAMA_ENDPOINT = "http://localhost:11434";
  const calls = [];
  t.mock.method(global, "fetch", async (_, options) => {
    const request = JSON.parse(options.body);
    const tool = request.tools[0].function;
    calls.push(request.messages[0].content);
    if (calls.length === 3) {
      assert.equal(tool.name, "submit_app_title");
      return Response.json({ message: { tool_calls: [{ function: { name: tool.name, arguments: { title: "Clock" } } }] } });
    }
    assert.equal(tool.name, "submit_app_action");
    assert.ok(!tool.parameters.properties.action.enum.includes("readDeviceApi"));
    const action = { action: "publishApp", html };
    if (calls.length === 1) return Response.json({ message: { content: JSON.stringify(action) } });
    return Response.json({ message: { tool_calls: [{ function: { name: tool.name, arguments: action } }] } });
  });
  const studio = new AppStudio("ollama", tempApps(t));
  await studio.generate(id, "Show the current time", device, new AbortController().signal, () => {}, {});
  assert.equal(studio.html(id), html);
  assert.equal(studio.session(id).title, "Clock");
  assert.equal(calls.length, 3);
  assert.match(calls[0], /system\.cpuCorePercents/);
  assert.doesNotMatch(calls[0], /readDeviceApi/);
  assert.match(calls[1], /complete publishApp action/);
});

test("physical voice buttons follow the local editor until it closes", () => {
  const { EventEmitter } = require("node:events");
  const Router = require("@koa/router");
  const { AppStudioWeb } = require("../dist/device/app-studio-web");
  const server = new AppStudioWeb(new Router(), { device: () => device });
  const messages = [];
  const local = Object.assign(new EventEmitter(), {
    readyState: 1, send: raw => messages.push(JSON.parse(raw)),
  });
  const headers = { host: "localhost:17881", origin: "http://localhost:17881" };
  server.addClient(local, { socket: { remoteAddress: "127.0.0.1" }, headers });
  const focus = active => server.handle(local, { type: "studio_voice_focus", active });
  assert.equal(server.forwardButton(true), false);
  focus(true);
  assert.equal(server.forwardButton(true), true);
  assert.equal(server.forwardButton(false), true);
  assert.deepEqual(messages, [true, false].map(pressed => ({ type: "studio_voice_button", pressed })));
  focus(false);
  assert.equal(server.forwardButton(true), false);
  focus(true);
  local.emit("close");
  assert.equal(server.forwardButton(true), false);
});

test("a stuck SoX recorder gets a second interrupt and a bounded force stop", t => {
  const { EventEmitter } = require("node:events");
  const { stopRecorder } = require("../dist/device/stop-recorder");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals = [];
  const child = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, kill: signal => signals.push(signal),
  });
  stopRecorder(child);
  t.mock.timers.tick(1500);
  assert.deepEqual(signals, ["SIGINT", "SIGINT", "SIGKILL"]);
  signals.length = 0;
  stopRecorder(child);
  child.emit("exit");
  t.mock.timers.tick(1500);
  assert.deepEqual(signals, ["SIGINT"]);
});
