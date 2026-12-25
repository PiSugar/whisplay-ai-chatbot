const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const run = promisify(execFile);

async function readWifi() {
  const { stdout } = await run("/usr/bin/nmcli", [
    "--terse", "--escape", "no", "--fields", "DEVICE,TYPE,STATE", "device", "status",
  ], { timeout: 3000, env: { ...process.env, LC_ALL: "C" } });
  const active = stdout.split("\n").map(line => line.split(":"))
    .find(([, type, state]) => type === "wifi" && state === "connected");
  if (!active) return { connected: false };

  const [device] = active;
  const scan = await run("/usr/bin/nmcli", [
    "--terse", "--escape", "no", "--fields", "ACTIVE,SSID,SIGNAL", "device", "wifi", "list",
    "ifname", device, "--rescan", "no",
  ], { timeout: 3000, env: { ...process.env, LC_ALL: "C" } });
  const match = scan.stdout.split("\n").map(line => line.match(/^yes:(.*):(\d+)$/)).find(Boolean);
  return { connected: true, ssid: match ? match[1] : null,
    signalPercent: match ? Number(match[2]) : null };
}

function readBattery() {
  return new Promise(resolve => {
    const socket = net.createConnection("/tmp/pisugar-server.sock");
    let buffer = "";
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1500);
    socket.on("connect", () => socket.write("get battery\n"));
    socket.on("data", chunk => {
      buffer += chunk;
      const match = buffer.match(/battery:\s*(\d+(?:\.\d+)?)(?:\s|$)/);
      if (match) {
        const percent = Number(match[1]);
        finish(percent >= 0 && percent <= 100 ? percent : null);
      }
    });
    socket.on("end", () => finish(null));
    socket.on("error", () => finish(null));
    socket.on("timeout", () => finish(null));
  });
}

async function readDevice() {
  const [batteryPercent, temperature] = await Promise.all([
    readBattery(),
    run("/usr/bin/vcgencmd", ["measure_temp"], { timeout: 2000 })
      .then(result => result.stdout.match(/temp=([\d.]+)/)?.[1] ?? null)
      .catch(() => null),
  ]);
  return {
    batteryPercent,
    cpuTemperatureC: temperature === null ? null : Number(temperature),
    uptimeMinutes: Math.floor(os.uptime() / 60),
  };
}

module.exports = {
  name: "local-device-status",
  displayName: "Local voice controls",
  version: "1.0.0",
  type: "llm-tools",
  activate({ env }) {
    // No model-callable tools. Only a new recognition result may match.
    const getTools = () => [];
    if (env.LOCAL_DEVICE_COMMANDS_ENABLED !== "true") {
      return { getTools, matchLocalCommand: () => null };
    }
    const languages = require("./language-config").loadLanguages();
    const query = require("./local-queries").createLocalQueryMatcher(languages, { readWifi, readDevice });
    const power = env.LOCAL_VOICE_SHUTDOWN === "true"
      ? require("./power").createPowerController({ languages }) : null;
    const dist = path.resolve(__dirname, "../../dist");
    const brightness = path.join(dist, "device/brightness-settings.js");
    const volume = path.join(dist, "utils/volume.js");
    const mixer = fs.existsSync(volume)
      ? require("./volume-commands").createVolumeController(require(volume)) : null;
    return {
      getTools,
      matchLocalCommand(text) {
        const reply = power?.handle(text);
        if (reply != null) return { reply };
        return query(text) || (fs.existsSync(brightness) &&
          require("./brightness-commands").matchBrightnessCommand(text, require(brightness))) ||
          mixer?.match(text) || null;
      },
    };
  },
};
