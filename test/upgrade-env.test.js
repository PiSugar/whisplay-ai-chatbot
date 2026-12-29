const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const dotenv = require("dotenv");
const { formatEnvLine } = require("../dist/utils/env-file");

test("upgrade-env keeps values that need quotes and leaves plain values unquoted", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "whisplay-upgrade-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "dist", "utils"), { recursive: true });
  for (const file of ["upgrade-env.js", "utils/env-file.js"]) {
    fs.copyFileSync(require.resolve(`../dist/${file}`), path.join(root, "dist", file));
  }
  fs.writeFileSync(path.join(root, ".env.template"), [
    "WHISPLAY_HAT_MODEL=auto",
    '# SYSTEM_PROMPT="You are a helpful assistant."',
    "OPENAI_MODEL=example-model",
  ].join("\n"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, [
    "WHISPLAY_HAT_MODEL=hat",
    'SYSTEM_PROMPT="Be brief. Never use # headings"',
    "OPENAI_MODEL='model #1'",
    `CUSTOM_DOUBLE='say "hi" #now'`,
    `CUSTOM_BACKSLASH='C:\\new #1'`,
    'CUSTOM_LINES="first\nsecond"',
    'CUSTOM_SPACES="  padded  "',
    "CUSTOM_EMPTY=",
    `CUSTOM_JSON='{"a": 1}'`,
  ].join("\n"));
  const before = dotenv.parse(fs.readFileSync(envPath));

  const { status, stderr } = spawnSync(process.execPath, [path.join(root, "dist", "upgrade-env.js")], {
    env: { ...process.env, NODE_PATH: path.resolve(__dirname, "../node_modules") },
    encoding: "utf8",
  });

  assert.equal(status, 0, stderr);
  const upgraded = fs.readFileSync(envPath, "utf8");
  assert.deepEqual(dotenv.parse(upgraded), before);
  assert.match(upgraded, /^WHISPLAY_HAT_MODEL=hat$/m);
  assert.match(upgraded, /^CUSTOM_JSON={"a": 1}$/m);
});

test("formatEnvLine keeps a value or refuses it, but never shortens it", () => {
  for (const value of [
    "plain",
    "",
    "Never use # headings",
    `Don't use "quotes" or \`code\``,
    "'tis open",
    "first\r\nsecond",
  ]) {
    const file = `${formatEnvLine("SYSTEM_PROMPT", value)}\nOTHER="it's \`fine\`"`;
    assert.deepEqual(dotenv.parse(file), { SYSTEM_PROMPT: value, OTHER: "it's `fine`" });
  }

  assert.throws(
    () => formatEnvLine("SYSTEM_PROMPT", "Don't use #, `code` or \"quotes\"."),
    (error) => /SYSTEM_PROMPT/.test(error.message) && !/Don't use/.test(error.message),
  );
});
