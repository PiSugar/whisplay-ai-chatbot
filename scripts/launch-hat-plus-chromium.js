const { execFileSync, spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

const [, , executable, url, ...options] = process.argv;
const args = options.filter(option => option !== "--password-store" && !option.startsWith("--password-store="));
// A dedicated kiosk profile uses Chromium's basic store without desktop keyring prompts.
args.push("--password-store=basic");
const wayland = args.includes("--ozone-platform=wayland");

function desktopSize() {
  if (!wayland) return;
  try {
    const outputs = JSON.parse(execFileSync("wlr-randr", ["--json"], {
      encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"],
    }));
    const name = process.env.WHISPLAY_HAT_PLUS_OUTPUT || "DSI-1";
    const output = outputs.find(item => item.name === name && item.enabled);
    const mode = output?.modes?.find(item => item.current);
    if (!mode || !(mode.width > 0 && mode.height > 0 && output.scale > 0)) return;
    const swapped = /(?:^|-)(90|270)$/.test(String(output.transform));
    return {
      width: Math.round((swapped ? mode.height : mode.width) / output.scale),
      height: Math.round((swapped ? mode.width : mode.height) / output.scale),
    };
  } catch {
    // Use Chromium's reported display geometry when the compositor query is unavailable.
  }
}

const initialSize = desktopSize();
if (initialSize) {
  const { width, height } = initialSize;
  console.log(`[hat-plus-ui] Wayland display size ${width}x${height}.`);
  args.push(`--window-size=${width},${height}`);
}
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
  let pageLoaded = false;
  let reportedMismatch = false;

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

    const document = await command("Runtime.evaluate", {
      expression: "({url:document.URL,width:innerWidth,height:innerHeight,screenWidth:screen.width,screenHeight:screen.height,rotation:document.body?.dataset.rotation})",
      returnByValue: true,
    }, sessionId);
    const viewport = document?.result?.value;
    const documentUrl = viewport?.url;
    if (documentUrl === url) {
      pageLoaded = true;
      const window = await command("Browser.getWindowForTarget", { targetId });
      if (!window?.bounds || !(viewport.width > 0 && viewport.height > 0)) continue;
      const display = desktopSize() ?? { width: viewport.screenWidth, height: viewport.screenHeight };
      const mismatched = display.width > 0 && display.height > 0 &&
        (Math.abs(display.width - viewport.width) > 2 || Math.abs(display.height - viewport.height) > 2);
      const fullscreen = window.bounds.windowState === "fullscreen";
      if (!fullscreen || mismatched) {
        if (fullscreen) {
          if (!reportedMismatch) {
            console.warn(`[hat-plus-ui] Chromium viewport ${viewport.width}x${viewport.height} does not match the display ${display.width}x${display.height}; reapplying fullscreen.`);
            reportedMismatch = true;
          }
          await command("Browser.setWindowBounds", { windowId: window.windowId, bounds: { windowState: "normal" } });
          await wait(250, undefined, { signal: stopped.signal });
        }
        await command("Browser.setWindowBounds", { windowId: window.windowId, bounds: { windowState: "fullscreen" } });
        continue;
      }
      console.log(`[hat-plus-ui] Chromium fullscreen (${viewport.width}x${viewport.height}, app rotation ${viewport.rotation ?? "unknown"}°).`);
      if (retried) console.log("[hat-plus-ui] Chromium loaded the kiosk page after retrying.");
      return;
    }
    if (documentUrl === "about:blank" || documentUrl?.startsWith("chrome-error:")) {
      if (!retried) console.log("[hat-plus-ui] Retrying Chromium kiosk navigation.");
      retried = true;
      await command("Page.navigate", { url }, sessionId);
    }
  }
  if (!stopped.signal.aborted) {
    const problem = pageLoaded ? "viewport did not match fullscreen output" : "page did not load";
    console.warn(`[hat-plus-ui] Chromium kiosk ${problem} during startup.`);
  }
}

verifyStartup().catch((error) => {
  if (error.name !== "AbortError") console.error(`[hat-plus-ui] Cannot verify Chromium startup: ${error.message}`);
});
