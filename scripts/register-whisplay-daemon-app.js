#!/usr/bin/env node

const fs = require("fs");
const net = require("net");

const SOCKET_PATH = "/tmp/whisplay-daemon.sock";
const APP_ID = "whisplay-ai-chatbot";
const DISPLAY_NAME = "AI Chatbot";
const ICON = "AI";

function sendRequest(socketPath, request) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let buffer = "";
    client.setTimeout(1500);
    client.on("connect", () => {
      client.write(`${JSON.stringify(request)}\n`);
    });
    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const idx = buffer.indexOf("\n");
      if (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        client.end();
        if (!line) {
          reject(new Error("empty daemon response"));
          return;
        }
        try {
          resolve(JSON.parse(line));
        } catch (err) {
          reject(err);
        }
      }
    });
    client.on("timeout", () => {
      client.destroy(new Error("daemon request timed out"));
    });
    client.on("error", reject);
  });
}

async function main() {
  if (!fs.existsSync(SOCKET_PATH)) {
    if (process.argv.includes("--require-daemon")) {
      console.error("[DaemonRegister] daemon socket missing");
      process.exitCode = 1;
      return;
    }
    console.log("[DaemonRegister] daemon socket not found, skip");
    return;
  }

  const repoRoot = process.cwd();
  const enableAutostart = process.argv.includes("--autostart");
  const request = {
    version: 1,
    cmd: "app.register",
    payload: {
      app_id: APP_ID,
      display_name: DISPLAY_NAME,
      icon: ICON,
      launch_command: "bash ./run_chatbot.sh >> ./chatbot.log 2>&1",
      cwd: repoRoot,
      persist: true,
    },
  };

  try {
    const res = await sendRequest(SOCKET_PATH, request);
    if (!res || !res.ok) {
      const reason = (res && res.error) || "unknown error";
      if (process.argv.includes("--require-daemon")) throw new Error(reason);
      console.log(`[DaemonRegister] register failed: ${reason}`);
      return;
    }
    console.log("[DaemonRegister] app registered to whisplay-daemon");
    if (!enableAutostart) {
      return;
    }

    const autostartRes = await sendRequest(SOCKET_PATH, {
      version: 1,
      cmd: "app.autostart.set",
      payload: { app_id: APP_ID },
    });
    if (!autostartRes || !autostartRes.ok) {
      const reason = (autostartRes && autostartRes.error) || "unknown error";
      throw new Error(`could not enable daemon autostart: ${reason}`);
    }
    console.log("[DaemonRegister] daemon autostart enabled for whisplay-ai-chatbot");

    const launchRes = await sendRequest(SOCKET_PATH, {
      version: 1,
      cmd: "app.launch",
      payload: { app_id: APP_ID },
    });
    if (!launchRes || !launchRes.ok) {
      const reason = (launchRes && launchRes.error) || "unknown error";
      if (process.argv.includes("--require-daemon")) throw new Error(reason);
      console.log(`[DaemonRegister] autostart saved; immediate launch skipped: ${reason}`);
      return;
    }
    console.log("[DaemonRegister] app launch requested");
  } catch (err) {
    console.error(`[DaemonRegister] setup failed: ${err.message}`);
    process.exitCode = 1;
  }
}

main();
