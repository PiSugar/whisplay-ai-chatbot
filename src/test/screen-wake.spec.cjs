const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "../../dist/device/screen-wake.js"), "utf8");

function wakeCommands(panelDrivers, env) {
  const commands = [];
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    process: { platform: "linux", env, getuid: () => 1000 },
    require(id) {
      if (id === "node:child_process") return {
        execFile: (command, args) => commands.push([command, ...args]),
      };
      if (id === "node:fs") return {
        existsSync: () => false,
        readdirSync: () => Object.keys(panelDrivers),
        readlinkSync: path => {
          const driver = panelDrivers[path.split("/").at(-2)];
          if (!driver) throw new Error("No driver link");
          return `../../../../bus/mipi-dsi/drivers/${driver}`;
        },
      };
      return require(id);
    },
  });
  exports.wakeScreen();
  return commands;
}

test("a UI or model override and other DSI hardware do not enable screen wake", () => {
  const env = { WHISPLAY_HAT_PLUS_ENABLED: "true", WHISPLAY_HAT_MODEL: "hat-plus", WAYLAND_DISPLAY: "wayland-0" };
  assert.deepEqual(wakeCommands({}, env), []);
  assert.deepEqual(wakeCommands({ "dsi.0": "panel-other" }, env), []);
});

test("a bound Whisplay Plus panel wakes the local Wayland or X11 session", () => {
  const drivers = { "dsi.0": null, "dsi.1": "panel-st7701p-pisugar" };
  assert.deepEqual(wakeCommands(drivers, { WAYLAND_DISPLAY: "wayland-0" }), [["wtype", "-k", "Shift_L"]]);
  assert.deepEqual(wakeCommands(drivers, { DISPLAY: ":0" }), [["xdotool", "key", "Shift_L"]]);
  assert.deepEqual(wakeCommands(drivers, {}), []);
});
