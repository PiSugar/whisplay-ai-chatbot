const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");

test("camera recovery and repeated button presses preserve normal shutter behavior", () => {
  const status = { camera_mode: false, camera_shot: "live" };
  let now = 1;
  let nextId = 1;
  let shots = 0;
  let resets = 0;
  let exits = 0;
  const timers = new Map();
  const fakeDisplay = {
    display(value) {
      Object.assign(status, value);
      if (value.camera_capture) shots++;
    },
    getCurrentStatus: () => status,
    resetButtonState: () => { resets++; },
  };
  const load = Module._load;
  const timeout = global.setTimeout;
  const cancel = global.clearTimeout;
  const dateNow = Date.now;
  const oldUsb = process.env.USB_CAMERA_DEVICE;
  const oldWeb = process.env.WEB_CAMERA_ENABLED;
  const oldProfile = process.env.WHISPLAY_CAMERA_HIGH_QUALITY;
  delete process.env.USB_CAMERA_DEVICE;
  delete process.env.WEB_CAMERA_ENABLED;
  process.env.WHISPLAY_CAMERA_HIGH_QUALITY = "true";
  Module._load = function (request, ...rest) {
    if (request === "../../device/display") return fakeDisplay;
    return load.call(this, request, ...rest);
  };
  global.setTimeout = (callback, delay) => {
    const id = nextId++;
    timers.set(id, { callback, deadline: now + delay });
    return id;
  };
  global.clearTimeout = id => timers.delete(id);
  Date.now = () => now;
  const advance = ms => {
    const end = now + ms;
    while (true) {
      const next = Array.from(timers).sort((a, b) => a[1].deadline - b[1].deadline)[0];
      if (!next || next[1].deadline > end) break;
      now = next[1].deadline;
      timers.delete(next[0]);
      next[1].callback();
    }
    now = end;
  };
  try {
    const camera = require("../dist/core/chat-flow/camera-mode.js");
    camera.onCameraModeExit(() => exits++);
    const press = () => {
      camera.handleCameraModePress();
      advance(100);
      camera.handleCameraModeRelease();
    };
    camera.enterCameraMode("first.jpg");
    press();
    assert.equal(shots, 1);
    advance(2000);
    assert.equal(status.camera_mode, true);
    press();
    assert.equal(shots, 1);
    camera.showCapturedPhoto();
    advance(2000);
    assert.equal(status.camera_mode, false);
    assert.equal(resets, 1);
    camera.enterCameraMode("timeout.jpg");
    press();
    advance(6000);
    assert.equal(status.camera_mode, false);
    assert.equal(resets, 2);
    camera.enterCameraMode("failure.jpg");
    press();
    camera.failCameraCapture();
    assert.equal(status.camera_mode, false);
    assert.equal(resets, 3);
    camera.enterCameraMode("burst.jpg");
    press();
    press();
    advance(300);
    press();
    assert.equal(status.camera_mode, false);
    assert.equal(resets, 4);
    camera.enterCameraMode("spaced.jpg");
    press();
    press();
    advance(1300);
    press();
    assert.equal(status.camera_mode, true);
    advance(6000);
    assert.equal(status.camera_mode, false);
    assert.equal(resets, 5);
    camera.enterCameraMode("hold.jpg");
    press();
    camera.handleCameraModePress();
    advance(2000);
    assert.equal(status.camera_mode, false);
    assert.equal(resets, 6);
    assert.equal(exits, 6);
  } finally {
    Module._load = load;
    global.setTimeout = timeout;
    global.clearTimeout = cancel;
    Date.now = dateNow;
    if (oldUsb !== undefined) process.env.USB_CAMERA_DEVICE = oldUsb;
    if (oldWeb !== undefined) process.env.WEB_CAMERA_ENABLED = oldWeb;
    if (oldProfile === undefined) delete process.env.WHISPLAY_CAMERA_HIGH_QUALITY;
    else process.env.WHISPLAY_CAMERA_HIGH_QUALITY = oldProfile;
  }
});
