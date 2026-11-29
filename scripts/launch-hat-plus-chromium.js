const { spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

const [, , executable, url, ...args] = process.argv;
const browser = spawn(executable, [...args, "--remote-debugging-pipe", url], {
  stdio: ["ignore", "inherit", "inherit", "pipe", "pipe"],
});
const input = browser.stdio[3];
const output = browser.stdio[4];
const pending = new Map();
const stopped = new AbortController();
let nextId = 0;
let buffered = "";

function closePipe() {
  stopped.abort();
  for (const reply of pending.values()) reply();
}

input.on("error", closePipe);
output.on("error", closePipe);
output.on("close", closePipe);
output.setEncoding("utf8");
output.on("data", (chunk) => {
  const messages = (buffered + chunk).split("\0");
  buffered = messages.pop();
  for (const message of messages) {
    const { id, result } = JSON.parse(message);
    pending.get(id)?.(result);
  }
});

browser.on("error", (error) => {
  console.error(`[hat-plus-ui] Cannot launch Chromium: ${error.message}`);
  process.exitCode = 1;
  closePipe();
});
browser.on("exit", (code) => {
  process.exitCode = code ?? 1;
  closePipe();
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => browser.kill(signal));
}

function command(method, params, sessionId) {
  if (stopped.signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const id = ++nextId;
    const timeout = setTimeout(() => finish(), 2500);
    function finish(result) {
      clearTimeout(timeout);
      pending.delete(id);
      resolve(result);
    }
    pending.set(id, finish);
    input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

async function verifyStartup() {
  let targetId;
  let sessionId;
  let retried = false;

  // After an offline cold boot Chromium may keep a blank document even after
  // its network service restarts. Verify the first navigation over a private pipe.
  for (let attempt = 0; attempt < 16; attempt++) {
    await wait(5000, undefined, { signal: stopped.signal });
    const targets = await command("Target.getTargets");
    const page = targets?.targetInfos.find(
      (target) => target.type === "page" && [url, "about:blank", ""].includes(target.url),
    );
    if (!page) continue;

    if (page.targetId !== targetId || !sessionId) {
      targetId = page.targetId;
      const attachment = await command("Target.attachToTarget", { targetId, flatten: true });
      sessionId = attachment?.sessionId;
    }
    if (!sessionId) continue;

    const document = await command("Runtime.evaluate", { expression: "document.URL" }, sessionId);
    const documentUrl = document?.result?.value;
    if (documentUrl === url) {
      if (retried) console.log("[hat-plus-ui] Chromium loaded the kiosk page after retrying.");
      return;
    }
    if (documentUrl === "about:blank" || documentUrl?.startsWith("chrome-error:")) {
      if (!retried) console.log("[hat-plus-ui] Retrying Chromium kiosk navigation.");
      retried = true;
      await command("Page.navigate", { url }, sessionId);
    }
  }
  if (!stopped.signal.aborted) console.warn("[hat-plus-ui] Chromium kiosk page did not load during startup.");
}

verifyStartup().catch((error) => {
  if (error.name !== "AbortError") console.error(`[hat-plus-ui] Cannot verify Chromium startup: ${error.message}`);
});
