const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const dotenv = require("dotenv");

test("configure masks secret defaults while preserving the values saved on Enter", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "whisplay-configure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, "dist", "configure-env.js");
  fs.mkdirSync(path.join(root, "dist", "utils"), { recursive: true });
  fs.copyFileSync(require.resolve("../dist/configure-env.js"), script);
  fs.copyFileSync(
    require.resolve("../dist/utils/env-file.js"),
    path.join(root, "dist", "utils", "env-file.js"),
  );
  fs.writeFileSync(path.join(root, ".env.template"), [
    "## Core",
    "OPENAI_API_KEY=template-credential",
    "OPENAI_MODEL=example-model",
    "# Options: example",
    "# WHISPLAY_IM_TOKEN=",
  ].join("\n"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, [
    "OPENAI_API_KEY=saved-credential",
    "WHISPLAY_IM_TOKEN=saved-token",
    'SYSTEM_PROMPT="Be brief. Never use # headings"',
  ].join("\n"));

  const child = spawn(process.execPath, [script], {
    env: { ...process.env, NODE_PATH: path.resolve(__dirname, "../node_modules") },
    timeout: 5000,
  });
  t.after(() => child.kill());
  const closed = once(child, "close");
  const steps = [
    ["> ", "1"], // Core
    ["> ", "1"], // API key
    ["> ", "1"], // Edit
    ["Enter value [default: ********]: ", ""],
    ["> ", "3"], // Back
    ["> ", "2"], // Model
    ["> ", "1"], // Edit
    ["Enter value [default: example-model]: ", ""],
    ["> ", "3"], // Back
    ["> ", "3"], // Token
    ["> ", "1"], // Edit
    ["> ", "2"], // Custom value
    ["Enter custom value [default: ********]: ", ""],
    ["> ", "4"], // Quit
  ];
  let step = 0;
  let screen = "";
  child.stdout.setEncoding("utf8");
  for await (const chunk of child.stdout) {
    screen += chunk;
    assert.doesNotMatch(screen, /saved-credential|template-credential|saved-token/);
    if (step < steps.length && screen.endsWith(steps[step][0])) {
      child.stdin.write(steps[step][1] + "\n");
      screen = "";
      step++;
    }
  }
  assert.deepEqual(await closed, [0, null]);
  assert.equal(step, steps.length);
  const saved = dotenv.parse(fs.readFileSync(envPath));
  assert.equal(saved.OPENAI_API_KEY, "saved-credential");
  assert.equal(saved.WHISPLAY_IM_TOKEN, "saved-token");
  assert.equal(saved.SYSTEM_PROMPT, "Be brief. Never use # headings");
});
