const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { parseAppTone, renderAppTone } = require("../dist/device/app-tone");
const { appRuntimeDocument } = require("../dist/device/app-runtime-document");
const { appRenderingGuide } = require("../dist/core/app-studio/skill");

const note = { frequency: 660, durationMs: 120 };

test("host checks the entire effect before playback", () => {
  for (const data of [
    { notes: [] }, { notes: null }, { notes: Array(9).fill(note) },
    { notes: Array(5).fill({ ...note, durationMs: 500 }) },
    { notes: [note, { ...note, volume: 1.01 }] }, { ...note, volume: -1 },
    { ...note, waveform: "bad" }, { ...note, frequency: 660.5 },
    { ...note, endFrequency: 3001 }, { ...note, attackMs: 60, releaseMs: 61 },
    { ...note, releaseMs: -1 }, { ...note, attackMs: 0.5 },
  ]) assert.equal(parseAppTone(data), undefined);
  assert.deepEqual(parseAppTone(note), { ...note, endFrequency: note.frequency });
});

test("one PCM buffer contains all shaped notes at 48 kHz with identical stereo channels", () => {
  const notes = ["triangle", "sine", "sawtooth", "square"].map(waveform =>
    ({ ...note, waveform, endFrequency: 900, volume: 0.5, attackMs: 10, releaseMs: 20 }));
  const pcm = renderAppTone(parseAppTone({ notes }));
  const size = 48 * note.durationMs * 4;
  assert.equal(pcm.length, size * notes.length);
  const shapes = new Set();
  for (let start = 0; start < pcm.length; start += size) {
    shapes.add(pcm.subarray(start, start + 200).toString("hex"));
    assert.equal(pcm.readInt16LE(start), 0);
    assert.equal(pcm.readInt16LE(start + size - 4), 0);
    let peak = 0;
    for (let i = start; i < start + size; i += 4) {
      assert.equal(pcm.readInt16LE(i), pcm.readInt16LE(i + 2));
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
    }
    assert.ok(peak > 5100 && peak < 5300);
  }
  assert.equal(shapes.size, 4);
  assert.ok(renderAppTone(parseAppTone({ ...note, volume: 0 })).every(x => x === 0));
});

test("only the Lyra runtime disables Web Audio before generated code runs", t => {
  const previous = process.env.WHISPLAY_LUCKFOX_CHROOT;
  t.after(() => {
    if (previous === undefined) delete process.env.WHISPLAY_LUCKFOX_CHROOT;
    else process.env.WHISPLAY_LUCKFOX_CHROOT = previous;
  });
  const html = "<!doctype html><html><head><script>window.appStarted=true</script></head></html>";
  delete process.env.WHISPLAY_LUCKFOX_CHROOT;
  assert.doesNotMatch(appRuntimeDocument(html), /AudioContext/);
  assert.match(appRenderingGuide(), /Web Audio is a fallback/);
  process.env.WHISPLAY_LUCKFOX_CHROOT = "1";
  assert.match(appRenderingGuide(), /Lyra requires host-only audio/);
  const page = appRuntimeDocument(html);
  const window = { AudioContext: class {}, webkitAudioContext: class {}, OfflineAudioContext: class {} };
  vm.runInNewContext(page.match(/<script>([^]*?)<\/script>/)[1], { window });
  assert.equal(window.appStarted, undefined);
  assert.equal(window.AudioContext, undefined);
  assert.equal(window.webkitAudioContext, undefined);
  assert.equal(window.OfflineAudioContext, undefined);
});
