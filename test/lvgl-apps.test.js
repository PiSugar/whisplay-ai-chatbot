const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { AppStudio } = require("../dist/core/app-studio/studio");
const { lvglScene } = require("../dist/core/app-studio/lvgl-scene");
const device = { camera: false, battery: false, browserAudio: false };
const scene = { width: 480, height: 640, widgets: [
  { id: "count", type: "label", x: 20, y: 80, w: 440, h: 60, text: "0" },
  { id: "increment", type: "button", x: 20, y: 160, w: 440, h: 60, text: "加一", method: "increment" },
] };
test("legacy web and native apps remain isolated across restarts and direct IDs", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "whisplay-mode-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const webId = randomUUID(), nativeId = randomUUID();
  const web = new AppStudio("mock", root, () => async () => ({
    action: "publishApp", html: "<!doctype html><title>Web</title>", reply: "Built", title: "Web",
  }), "web");
  await web.generate(webId, "build", device, new AbortController().signal, () => {}, {});
  const record = JSON.parse(readFileSync(path.join(root, webId + ".json")));
  delete record.mode; // Records saved before interface selection must still load as web.
  writeFileSync(path.join(root, webId + ".json"), JSON.stringify(record));
  const native = new AppStudio("mock", root, () => async (prompt, messages, signal, tool, mode) => {
    assert.equal(mode, "lvgl");
    assert.match(prompt, /native LVGL/);
    return { action: "publishLvglApp", scene: JSON.stringify(scene), reply: "Built", title: "计数器",
      files: { "backend.js": "globalThis.appBackend={handleRequest(){return {updates:{count:{text:'1'}}}}}" } };
  }, "lvgl");
  assert.deepEqual(native.list(), []);
  assert.equal(native.package(webId), undefined);
  assert.throws(() => native.session(webId));
  assert.throws(() => native.delete(webId), /another interface/);
  await assert.rejects(native.generate(webId, "overwrite", device, new AbortController().signal, () => {}, {}), /another interface/);
  await native.generate(nativeId, "build a counter", device, new AbortController().signal, () => {}, {});
  assert.equal(native.package(nativeId).scene.widgets[1].text, "加一");
  const reopenedWeb = new AppStudio("mock", root, undefined, "web");
  assert.deepEqual(reopenedWeb.list().map(a => a.id), [webId]);
  assert.equal(reopenedWeb.package(nativeId), undefined);
  assert.throws(() => reopenedWeb.saveSettings(nativeId, {}));
  assert.throws(() => reopenedWeb.delete(nativeId));
  const reopenedNative = new AppStudio("mock", root, undefined, "lvgl");
  assert.deepEqual(reopenedNative.list().map(a => a.id), [nativeId]);
  assert.equal(reopenedNative.package(nativeId).mode, "lvgl");
});
test("native scene validation protects host navigation and limits widget packages", () => {
  assert.equal(lvglScene.safeParse(scene).success, true);
  for (const widget of [
    { ...scene.widgets[0], id: "host_back" },
    { ...scene.widgets[0], y: 620 },
    { ...scene.widgets[0], x: 400 },
    { ...scene.widgets[0], type: "html" },
  ]) assert.equal(lvglScene.safeParse({ ...scene, widgets: [widget] }).success, false);
});

test("coding tools expose only the current interface output format", () => {
  const { toolDefinition } = require("../dist/core/app-studio/coding-model");
  const native = toolDefinition("action", "lvgl").parameters.properties;
  assert.deepEqual(native.action.enum, ["publishLvglApp", "reply", "inspectHardware"]);
  assert.ok(native.scene); assert.equal(native.html, undefined); assert.equal(native.edits, undefined);
  const web = toolDefinition("action", "web").parameters.properties;
  assert.deepEqual(web.action.enum, ["publishApp", "editApp", "reply", "inspectHardware"]);
  assert.ok(web.html); assert.ok(web.edits); assert.equal(web.scene, undefined);
});
