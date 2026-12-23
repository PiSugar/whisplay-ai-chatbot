const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createServer } = require("node:net");
const { once } = require("node:events");
const child = require("node:child_process");
const { CameraPreview, sendCameraDaemonCommand } = require("../dist/device/camera-daemon");
const { HatPlusDisplayServer } = require("../dist/device/hat-plus-display");

function hat() {
  // Exercise the actual HAT+ camera mode transitions without launching its UI.
  return Object.assign(Object.create(HatPlusDisplayServer.prototype), {
    cameraPreview: new CameraPreview(),
    broadcastState() {},
  });
}

async function fixture(t, dropPreview = false) {
  const requests = [];
  let starts = 0;
  let lost = false;
  const server = createServer(socket => {
    socket.once("data", data => {
      const request = JSON.parse(data);
      requests.push(request);
      if (dropPreview && request.cmd === "start_stream") {
        socket.destroy();
        return;
      }
      if (request.cmd === "capture" && !lost) {
        lost = true;
        server.close();
        socket.destroy();
        return;
      }
      socket.end('{"ok":true}\n');
    });
  });
  const previous = { ...process.env };
  t.after(() => {
    if (server.listening) server.close();
    for (const key of ["WHISPLAY_CAMERA_DAEMON_PORT", "WEB_CAMERA_ENABLED"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  process.env.WHISPLAY_CAMERA_DAEMON_PORT = String(port);
  process.env.WEB_CAMERA_ENABLED = "false";
  t.mock.method(child, "execFile", (file, args, options, done) => {
    assert.equal(file, "python3");
    assert.deepEqual(args, ["camera.py", "--ensure-daemon"]);
    starts++;
    server.listen(port, "127.0.0.1", () => done(null, "ready"));
  });
  return { requests, starts: () => starts, server };
}

test("HAT+ reopens preview after daemon exit and never replays the lost shutter", async t => {
  const { requests, starts } = await fixture(t);
  const display = hat();
  display.updateStatus({ camera_mode: true });
  await display.waitForCameraPreview();
  await assert.rejects(sendCameraDaemonCommand("capture", { path: "lost.jpg" }));
  assert.equal(starts(), 0);
  display.updateStatus({ camera_mode: false });
  display.updateStatus({ camera_mode: true });
  await display.waitForCameraPreview();
  assert.equal(starts(), 1);
  assert.deepEqual(requests.map(r => r.cmd), ["start_stream", "capture", "start_stream"]);
  await sendCameraDaemonCommand("capture", { path: "new.jpg" });
  display.updateStatus({ camera_mode: false });
  await display.cameraPreview.transition;
  assert.deepEqual(requests.filter(r => r.cmd === "capture").map(r => r.path), ["lost.jpg", "new.jpg"]);
  assert.equal(requests.at(-1).cmd, "stop_stream");
});

test("closing a recovering preview does not leak a stream or capture a photo", async t => {
  const { server, requests } = await fixture(t);
  server.close();
  const display = hat();
  display.updateStatus({ camera_mode: true });
  display.updateStatus({ camera_mode: false });
  await assert.rejects(display.waitForCameraPreview(), /unavailable/);
  assert.deepEqual(requests, []);
});

test("a lost preview reply releases only the attempted subscription", async t => {
  const { requests, starts } = await fixture(t, true);
  const display = hat();
  display.updateStatus({ camera_mode: true });
  await assert.rejects(display.waitForCameraPreview(), /unavailable/);
  assert.equal(starts(), 0);
  assert.deepEqual(requests.map(r => r.cmd), ["start_stream", "stop_stream"]);
  assert.ok(requests[0].stream_id);
  assert.equal(requests[0].stream_id, requests[1].stream_id);
});

// Avoid starting the application singleton's hardware and signal handlers.
function controller(daemon) {
  const exports = {};
  const mocks = {
    dotenv: { config() {} },
    fs: { existsSync: () => false },
    "../utils/hat-detect": { detectHatModel: () => "classic", isHatPlusUiEnabled: () => false },
    "./hat-plus-app-hardware": { HatPlusMotion: class {} },
    "./camera-daemon": daemon,
    "./screen-wake": { wakeScreen() {} },
  };
  const source = require("node:fs").readFileSync(require.resolve("../dist/device/display"), "utf8");
  require("node:vm").runInNewContext(source, {
    exports, require: id => mocks[id] || {},
    process: { env: { WHISPLAY_DEVICE_ENABLED: "false" }, on() {} },
  });
  const display = new exports.WhisplayDisplay();
  display.sendToDisplay = () => {};
  return display;
}

test("a cancelled pending shutter cannot run in the next camera session", async () => {
  const sent = [];
  const display = controller({ sendCameraDaemonCommand: async (_, p) => sent.push(p.path) });
  let resume;
  const pending = new Promise(resolve => { resume = resolve; });
  display.hatPlusDisplay = { updateStatus() {}, waitForCameraPreview: () => pending };
  await display.display({ camera_mode: true, capture_image_path: "cancelled.jpg" });
  await display.display({ camera_shot: "pending", camera_capture: true });
  await display.display({ camera_mode: false, camera_shot: "live" });
  await display.display({ camera_mode: true, capture_image_path: "fresh.jpg" });
  await display.display({ camera_shot: "pending", camera_capture: true });
  resume();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ["fresh.jpg"]);
});

test("duplicate button edges and an old release cannot trigger a new gesture", () => {
  const display = controller({});
  const events = [];
  display.onButtonPressed(() => events.push("down"));
  display.onButtonReleased(() => events.push("up"));
  display.onButtonDoubleClick(() => events.push("double"));
  display.handleButtonPressedEvent(true);
  display.handleButtonPressedEvent(true);
  display.resetButtonState();
  display.handleButtonReleasedEvent(true);
  for (let i = 0; i < 2; i++) {
    display.handleButtonPressedEvent(true);
    display.handleButtonReleasedEvent(false);
    display.handleButtonReleasedEvent(true);
  }
  assert.deepEqual(events, ["down", "down", "up", "down", "up", "double"]);
});

test("a display without a failure handler returns to live preview", async () => {
  const display = controller({});
  await display.display({ camera_mode: true, camera_shot: "pending", capture_image_path: "a.jpg" });
  display.handleCameraCaptureFailure("old.jpg", "stale");
  assert.equal(display.getCurrentStatus().camera_shot, "pending");
  display.handleCameraCaptureFailure("a.jpg", "lost");
  assert.equal(display.getCurrentStatus().camera_shot, "live");
});
