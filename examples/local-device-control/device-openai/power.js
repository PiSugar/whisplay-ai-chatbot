const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { loadLanguages, buildCommandMap, normalize } = require("./language-config");

const execute = promisify(execFile);

function createPowerController({ languages = loadLanguages(), now = Date.now, schedule = setTimeout, cancel = clearTimeout,
  poweroff = () => execute("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", "poweroff"], { timeout: 5000 }),
} = {}) {
  const phrases = buildCommandMap(languages);
  let pendingUntil = null;
  let timer = null;
  let executing = false;

  return {
    reset() { pendingUntil = null; },
    handle(text) {
      if (typeof text !== "string") return null;
      if (pendingUntil !== null && now() > pendingUntil) pendingUntil = null;
      const command = phrases.get(normalize(text));
      if (!command) { pendingUntil = null; return null; }
      const reply = command.replies;
      if (executing) return reply.executing;
      if (command.action === "cancel") {
        pendingUntil = null;
        if (timer !== null) cancel(timer);
        timer = null;
        return reply.cancel;
      }
      if (timer !== null) return reply.confirm;
      if (command.action === "request") {
        pendingUntil = now() + 60_000;
        return reply.request;
      }
      if (pendingUntil === null) return reply.expired;

      pendingUntil = null;
      timer = schedule(() => {
        timer = null;
        executing = true;
        console.log("[DeviceControl] Confirmed local shutdown.");
        Promise.resolve().then(poweroff).catch(error => {
          executing = false;
          console.error("[DeviceControl] Shutdown failed:", error.message);
        });
      }, 12_000);
      return reply.confirm;
    },
  };
}

module.exports = { createPowerController };
