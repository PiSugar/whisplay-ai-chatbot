const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.CLEAN_DATA_FOLDER_ON_START = "false";
process.env.ASR_SERVER = "test";
process.env.TTS_SERVER = "test";
process.env.IMAGE_GENERATION_SERVER = "";
process.env.WEB_SEARCH_ENABLED = "false";
process.env.LLM_SERVER = "eai182x";
process.env.VISION_SERVER = "eai182x";
process.env.EAI182X_API_BASE_URL = "http://127.0.0.1:8080/v1";
process.env.EAI182X_LLM_MODEL = "";
process.env.EAI182X_VISION_MODEL = "";
process.env.USE_CAPTURED_IMAGE_IN_CHAT = "true";
process.env.EAI182X_ENABLE_TOOLS = "false";
process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";

test("EAI182X streams local chat and retains a photo until history is reset", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "eai182x-test-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const photo = path.join(workDir, "photo.jpg");
  fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const requests = [];
  t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(String(url), "http://127.0.0.1:8080/v1/chat/completions");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "Qwen3.5-2B");
    assert.equal(body.stream, true);
    requests.push(body);
    return new Response(
      'data: {"choices":[{"delta":{"content":"红色"}}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const writeFileSync = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (file, ...args) => {
    if (path.basename(file).startsWith("eai182x_chat_history_")) {
      return writeFileSync(path.join(workDir, "history.json"), ...args);
    }
    return writeFileSync(file, ...args);
  });
  const { chatWithLLMStream, resetChatHistory } = require("../dist/cloud-api/server");
  const { setPendingCapturedImgForChat } = require("../dist/utils/image");

  const ask = async (content) => {
    let reply = "";
    let ended = false;
    await chatWithLLMStream(
      [{ role: "user", content }],
      (chunk) => { reply += chunk; },
      () => { ended = true; },
    );
    assert.equal(reply, "红色");
    assert.equal(ended, true);
  };

  setPendingCapturedImgForChat(photo);
  await ask("图片是什么颜色？");
  await ask("再确认一下。");
  resetChatHistory();
  await ask("你好。");

  const attachedPhoto = {
    type: "image_url",
    image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(photo).toString("base64")}` },
  };
  assert.deepEqual(requests[0].messages[1].content[1], attachedPhoto);
  assert.deepEqual(requests[1].messages[1].content[1], attachedPhoto);
  assert.equal(requests[1].messages.at(-1).content, "再确认一下。");
  assert.equal(requests[2].messages.length, 2);
  assert.equal(requests[2].messages[1].content, "你好。");
});

test("EAI182X TTS returns playable WAV bytes and cleans the demo output", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "eai182x-tts-test-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const { pcm16WavHeader } = require("../dist/utils/pcm-wav");
  const { createEai182xTtsProvider } = require("../dist/cloud-api/local/eai182x");
  const samples = Buffer.alloc(16000 * 2);
  const wav = Buffer.concat([pcm16WavHeader(samples.length, 16000, 1), samples]);
  fs.writeFileSync(path.join(workDir, "source.wav"), wav);
  const binary = path.join(workDir, "tts-demo");
  fs.writeFileSync(binary, `#!/usr/bin/env node
const { copyFileSync } = require("node:fs");
const path = require("node:path");
const [, , modelDir, speaker, outputDir, text] = process.argv;
if (speaker !== "girl_base" || text !== "你好，世界。") process.exit(1);
copyFileSync(path.join(modelDir, "source.wav"), path.join(outputDir, "output.wav"));
`, { mode: 0o700 });
  const provider = createEai182xTtsProvider({
    env: { EAI182X_TTS_BINARY: binary, EAI182X_TTS_MODEL_DIR: workDir },
    ttsDir: workDir,
  });

  const result = await provider.ttsProcessor("你好，世界。");
  assert.deepEqual(result.buffer, wav);
  assert.equal(result.duration, 1000);
  assert.deepEqual(fs.readdirSync(workDir).sort(), ["source.wav", "tts-demo"]);
});
