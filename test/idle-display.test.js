const { test } = require("node:test");
const assert = require("node:assert/strict");
const { idleDisplayPayload } = require("../dist/device/idle-display");
const idle = { status: "idle", camera_mode: false, RGB: "#000055" };
const env = { WHISPLAY_IDLE_BRIGHTNESS: "10", WHISPLAY_IDLE_LED_OFF: "true" };
const normal = { brightness: 65, RGB: idle.RGB };
test("idle dimming and LED are independent opt-ins", () => {
  for (const raw of [undefined, "", "0", "-1", "101", "1.1", "oops"]) {
    assert.deepEqual(idleDisplayPayload(normal, idle, null, { WHISPLAY_IDLE_BRIGHTNESS: raw }), normal);
  }
  assert.deepEqual(idleDisplayPayload(normal, idle, null, env), { brightness: 10, RGB: "#000000" });
  assert.equal(normal.brightness, 65);
  assert.equal(idleDisplayPayload(normal, idle, null, {WHISPLAY_IDLE_BRIGHTNESS:"1"}).RGB, idle.RGB);
});
test("camera, app LED, wake and incremental updates preserve requested state", () => {
  assert.equal(idleDisplayPayload({text:"tick"}, idle, null, env).brightness, 10);
  assert.equal(idleDisplayPayload(normal, idle, "#abcdef", env).RGB, "#abcdef");
  assert.deepEqual(idleDisplayPayload(normal, {...idle, camera_mode:true}, null, env), {...normal, brightness:100});
  assert.deepEqual(idleDisplayPayload({status:"listening", brightness:65}, {...idle, status:"listening"}, null, env), {...normal, status:"listening"});
});
test("partial updates never replay a blocking LED fade", () => {
  for (const payload of [{text:"tick"}, {camera_capture:true}, {brightness:65}, {battery_level:20}]) {
    assert.equal("RGB" in idleDisplayPayload(payload, idle, null, env), false);
  }
});
