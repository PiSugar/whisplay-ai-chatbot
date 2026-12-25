const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("conversation brightness persists independently from idle and camera brightness", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "whisplay-brightness-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.LOCAL_DEVICE_COMMANDS_ENABLED = "true";
  process.env.WHISPLAY_DISPLAY_SETTINGS_PATH = path.join(dir, "brightness.json");
  process.env.WHISPLAY_IDLE_BRIGHTNESS = "10";
  process.env.WHISPLAY_ACTIVE_BRIGHTNESS = "100";

  const modulePath = require.resolve("../dist/device/brightness-settings");
  const settings = require(modulePath);
  assert.equal(settings.getBrightnessForStatus("idle"), 10);
  assert.equal(settings.setConversationBrightness(80), 80);
  assert.equal(settings.getBrightnessForStatus("listening"), 80);
  assert.equal(settings.getBrightnessForStatus("answering..."), 80);
  assert.equal(settings.getBrightnessForStatus("camera"), 100);
  assert.equal(settings.getBrightnessForStatus("idle", true), 100);
  assert.equal(settings.getBrightnessForStatus("idle"), 10);
  assert.equal(settings.setConversationBrightness(10), 10);
  assert.equal(settings.adjustConversationBrightness(10), 20);
  assert.equal(settings.getBrightnessForStatus("camera"), 100);
  assert.throws(() => settings.setConversationBrightness(101), RangeError);
  delete require.cache[modulePath];
  const restored = require(modulePath);
  assert.equal(restored.getBrightnessForStatus("listening"), 20);
  assert.equal(restored.getBrightnessForStatus("idle"), 10);
});
