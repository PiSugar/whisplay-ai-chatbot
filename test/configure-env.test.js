const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const dotenv = require("dotenv");

const createProject = (t, template, env) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "whisplay-configure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, "dist", "configure-env.js");
  fs.mkdirSync(path.join(root, "dist", "utils"), { recursive: true });
  fs.copyFileSync(require.resolve("../dist/configure-env.js"), script);
  fs.copyFileSync(
    require.resolve("../dist/utils/env-file.js"),
    path.join(root, "dist", "utils", "env-file.js"),
  );
  fs.writeFileSync(path.join(root, ".env.template"), template.join("\n"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, env.join("\n"));

  const child = spawn(process.execPath, [script], {
    env: { ...process.env, NODE_PATH: path.resolve(__dirname, "../node_modules") },
    timeout: 5000,
  });
  t.after(() => child.kill());
  return { child, envPath };
};

const answer = async (child, steps, checkScreen) => {
  let step = 0;
  let screen = "";
  child.stdout.setEncoding("utf8");
  for await (const chunk of child.stdout) {
    screen += chunk;
    checkScreen(screen);
    if (step < steps.length && screen.endsWith(steps[step][0])) {
      child.stdin.write(steps[step][1] + "\n");
      screen = "";
      step++;
    }
  }
  assert.equal(step, steps.length);
};

test("configure masks secret defaults while preserving the values saved on Enter", async (t) => {
  const { child, envPath } = createProject(t, [
    "## Core",
    "OPENAI_API_KEY=template-credential",
    "OPENAI_MODEL=example-model",
    "# Options: example",
    "# WHISPLAY_IM_TOKEN=",
  ], [
    "OPENAI_API_KEY=saved-credential",
    "WHISPLAY_IM_TOKEN=saved-token",
    'SYSTEM_PROMPT="Be brief. Never use # headings"',
  ]);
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
  await answer(child, steps, (screen) => {
    assert.doesNotMatch(screen, /saved-credential|template-credential|saved-token/);
  });
  assert.deepEqual(await closed, [0, null]);
  const saved = dotenv.parse(fs.readFileSync(envPath));
  assert.equal(saved.OPENAI_API_KEY, "saved-credential");
  assert.equal(saved.WHISPLAY_IM_TOKEN, "saved-token");
  assert.equal(saved.SYSTEM_PROMPT, "Be brief. Never use # headings");
});

test("configure leaves .env unchanged when no quotes can keep a value", async (t) => {
  const { child, envPath } = createProject(t, ["## Core", "SYSTEM_PROMPT=example"], [
    "SYSTEM_PROMPT=saved prompt",
    "CUSTOM_KEY=custom",
  ]);
  const before = fs.readFileSync(envPath, "utf8");
  const closed = once(child, "close");
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
  await answer(child, [
    ["> ", "1"], // Core
    ["> ", "1"], // Prompt
    ["> ", "1"], // Edit
    ["Enter value [default: saved prompt]: ", "Don't use #, `code` or \"quotes\"."],
  ], (screen) => assert.doesNotMatch(screen, /Don't use|Saved SYSTEM_PROMPT/));

  assert.deepEqual(await closed, [1, null]);
  assert.match(errors, /Configure failed: SYSTEM_PROMPT/);
  assert.doesNotMatch(errors, /Don't use/);
  assert.equal(fs.readFileSync(envPath, "utf8"), before);
});
