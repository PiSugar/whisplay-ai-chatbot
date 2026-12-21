const assert = require("node:assert/strict");
const { test } = require("node:test");
const { toTraditionalChineseTranscript: convert } = require("../dist/cloud-api/openai/openai-asr");

test("optional Chinese normalization preserves detected Japanese and English", () => {
  assert.equal(convert("请告诉我现在的声音和网路设置。", [{ code: "zh" }]),
    "請告訴我現在的聲音和網路設置。");
  assert.equal(convert("東京都新宿区", [{ code: "ja" }]), "東京都新宿区");
  assert.equal(convert("音量を調整してください。", [{ code: "ja" }]), "音量を調整してください。");
  assert.equal(convert("What is the volume?", [{ code: "en" }]), "What is the volume?");
  assert.equal(convert("请调整声音。"), "請調整聲音。");
});
