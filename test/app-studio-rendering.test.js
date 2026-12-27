const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { AppStudio, AppOutputError } = require("../dist/core/app-studio/studio");

for (const mode of ["skill", "prompt"]) {
  for (const ui of ["web", "lvgl"]) {
    test(`${mode} on ${ui} includes rendering guidance before generation and edits`, async t => {
      const root = mkdtempSync(path.join(tmpdir(), "whisplay-rendering-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      for (const [key, value] of Object.entries({ CODING_LLM_MODE: mode, WHISPLAY_HAT_PLUS_UI: ui })) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => {
          if (previous === undefined) delete process.env[key];
          else process.env[key] = previous;
        });
      }
      const prompts = [];
      const studio = new AppStudio("mock", root, () => async (system, messages, signal, kind) => {
        prompts.push({ system, kind });
        if (prompts.length === 2) throw new AppOutputError("invalid_action", "Missing tool call");
        return { action: "publishApp", title: "Demo", html: "<!doctype html><title>Demo</title>" };
      });
      const id = randomUUID();
      const device = { camera: false, battery: false, browserAudio: false };
      const signal = new AbortController().signal;
      await studio.generate(id, "Build a counter", device, signal, () => {}, {});
      await studio.generate(id, "Add a button", device, signal, () => {});
      assert.deepEqual(prompts.map(p => p.kind), ["action", "action", "full"]);
      for (const { system } of prompts) {
        assert.match(system, /data\.capabilities\.speaker/);
        assert.match(system, /action: "info"/);
        assert.match(system, /action: "tone", frequency: 660, durationMs: 160/);
        assert.match(system, /inline SVG/);
        assert.match(system, /viewBox="0 0 24 24"/);
        assert.match(system, /icon fonts/);
        assert.equal(system.includes("backdrop-filter"), ui === "lvgl");
        assert.equal(system.includes("limited CPU"), ui === "lvgl");
      }
    });
  }
}

test("Lyra retries a generated Web Audio asset with host-only instructions", async t => {
  const previous = process.env.WHISPLAY_LUCKFOX_CHROOT;
  const root = mkdtempSync(path.join(tmpdir(), "whisplay-sound-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.WHISPLAY_LUCKFOX_CHROOT;
    else process.env.WHISPLAY_LUCKFOX_CHROOT = previous;
  });
  process.env.WHISPLAY_LUCKFOX_CHROOT = "1";
  const calls = [];
  const studio = new AppStudio("mock", root, () => async (system, messages, signal, kind) => {
    calls.push(kind);
    assert.match(system, /Lyra requires host-only audio/);
    if (kind === "full") assert.match(system, /Remove all Web Audio contexts/);
    return { action: "publishApp", title: "Demo", html: "<!doctype html><title>Demo</title>",
      files: kind === "action" ? { "effect.js": "new window.AudioContext()" } : {} };
  });
  await studio.generate(randomUUID(), "Build a demo", { camera: false, battery: false, browserAudio: false },
    new AbortController().signal, () => {}, {});
  assert.deepEqual(calls, ["action", "full"]);
});
