const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { AppStudio } = require("../dist/core/app-studio/studio");
const device = { camera: false, battery: false, browserAudio: false };

test("LVGL and Web editors use the same HTML library and leave legacy native files alone", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "whisplay-html-studio-"));
  const previous = process.env.WHISPLAY_HAT_PLUS_UI;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.WHISPLAY_HAT_PLUS_UI;
    else process.env.WHISPLAY_HAT_PLUS_UI = previous;
  });
  const legacyId = randomUUID();
  const legacyPath = path.join(root, legacyId + ".json");
  const legacy = JSON.stringify({ id: legacyId, mode: "lvgl", scene: {} });
  writeFileSync(legacyPath, legacy);
  process.env.WHISPLAY_HAT_PLUS_UI = "lvgl";
  const { toolDefinition } = require("../dist/core/app-studio/coding-model");
  const promptActions = ["editApp", "publishApp", "reply", "inspectHardware"];
  const promptProperties = toolDefinition("action", "prompt").parameters.properties;
  const skillProperties = toolDefinition("action", "skill").parameters.properties;
  assert.deepEqual(promptProperties.action.enum, promptActions);
  assert.deepEqual(skillProperties.action.enum, [...promptActions, "readDeviceApi"]);
  assert.equal(promptProperties.scene, undefined);
  assert.equal(skillProperties.scene, undefined);
  const studio = new AppStudio("mock", root, () => async prompt => {
    assert.match(prompt, /responsive index\.html/);
    return { action: "publishApp", html: "<!doctype html><title>Counter</title>" };
  });
  const id = randomUUID();
  assert.equal(await studio.generate(id, "Make a counter", device, new AbortController().signal,
    () => {}, { title: "Counter" }), "published");
  assert.equal(studio.session(id).messages.at(-1).content, "App created.");
  assert.equal(studio.package(legacyId), undefined);
  assert.throws(() => studio.delete(legacyId), /legacy native/);
  assert.equal(readFileSync(legacyPath, "utf8"), legacy);

  process.env.WHISPLAY_HAT_PLUS_UI = "web";
  const reopened = new AppStudio("mock", root);
  assert.deepEqual(reopened.list().map(app => app.id), [id]);
  assert.equal(reopened.package(id).mode, "web");
});

test("the Chromium kiosk handles cancellation and opens the next app on the same connection", async t => {
  const { EventEmitter } = require("node:events");
  const { AppStudioWeb } = require("../dist/device/app-studio-web");
  const previous = process.env.WHISPLAY_HAT_PLUS_UI;
  t.after(() => {
    if (previous === undefined) delete process.env.WHISPLAY_HAT_PLUS_UI;
    else process.env.WHISPLAY_HAT_PLUS_UI = previous;
  });
  process.env.WHISPLAY_HAT_PLUS_UI = "lvgl";
  let registered;
  const studio = new AppStudioWeb({ get() {} }, {
    device: () => device, onBrowserRegistered: socket => { registered = socket; },
  });
  studio.studio.package = id => ({ id, mode: "web", revision: 1, files: {} });
  const request = { socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "127.0.0.1:17881", origin: "http://127.0.0.1:17881" } };
  function client() {
    const socket = new EventEmitter();
    const messages = [];
    socket.readyState = 1;
    socket.send = raw => messages.push(JSON.parse(raw));
    studio.addClient(socket, request);
    return { socket, messages, send: (type, id, rotation) => studio.handle(socket, { type, id, rotation }) };
  }
  const native = client();
  const browser = client();
  native.send("studio_browser_prepare", "first", 90);
  native.send("studio_browser_cancel", "first");
  browser.send("studio_browser_register");
  assert.equal(registered, browser.socket);
  assert.deepEqual(browser.messages, [{ type: "studio_browser_status", ready: true }]);
  assert.deepEqual(native.messages.slice(-2), [
    { type: "studio_browser_exited", id: "first" },
    { type: "studio_browser_status", ready: true },
  ]);
  for (const type of ["studio_session", "studio_list"]) {
    studio.broadcast({ type });
    assert.equal(native.messages.at(-1).type, type);
    assert.equal(browser.messages.at(-1).type, "studio_browser_status");
  }

  for (const id of ["first", "second"]) {
    native.send("studio_browser_prepare", id, 90);
    assert.deepEqual(browser.messages.at(-1), { type: "studio_browser_open", id, rotation: 90 });
    browser.send("studio_runtime_open", id);
    assert.equal(browser.messages.at(-1).type, "studio_runtime_opened");
    browser.send("studio_browser_ready", id);
    assert.deepEqual(native.messages.at(-1), { type: "studio_browser_ready", id });
    browser.send("studio_browser_exit", id);
    assert.deepEqual(browser.messages.at(-1), { type: "studio_browser_reset", id });
    assert.deepEqual(native.messages.at(-1), { type: "studio_browser_exited", id });
  }
});
