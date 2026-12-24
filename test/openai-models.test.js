const assert = require("node:assert/strict");
const { test } = require("node:test");
const undici = require("undici");

Object.assign(process.env, {
  OPENAI_API_KEY: "test",
  OPENAI_API_BASE_URL: "https://relay.invalid/v1",
  OPENAI_LLM_MODEL: "", OPENAI_ASR_MODEL: "", OPENAI_VISION_MODEL: "",
  OPENAI_VOICE_MODEL: "", OPENAI_VOICE_TYPE: "", CODING_LLM_MODEL: "",
});
const { openai, openaiLLMModel, openaiVisionModel } = require("../dist/cloud-api/openai/openai");
const { codingModelName } = require("../dist/core/app-studio/coding-model-config");
const { chatToolOptions, openaiSpeechConfig } = require("../dist/cloud-api/openai/models");
const { realtimeSpeech } = require("../dist/cloud-api/openai/realtime-speech");

test("OpenAI defaults for chat, vision, App Studio and recorded speech", async t => {
  assert.equal(openaiLLMModel, "gpt-6-luna");
  assert.equal(openaiVisionModel, openaiLLMModel);
  assert.equal(codingModelName("openai"), openaiLLMModel);
  assert.deepEqual(chatToolOptions(openaiLLMModel), { reasoning_effort: "none" });
  assert.deepEqual(chatToolOptions("relay"), {});
  t.mock.method(openai.audio.transcriptions, "create", async ({ file, model }) => {
    file.destroy();
    return { text: model };
  });
  const { recognizeAudio } = require("../dist/cloud-api/openai/openai-asr");
  assert.equal(await recognizeAudio(__filename), "gpt-transcribe");
});

test("Realtime audio chunks become one 24 kHz mono WAV", async t => {
  let request, closed = false;
  const original = undici.WebSocket;
  t.after(() => { undici.WebSocket = original; });
  undici.WebSocket = class {
    constructor(url) {
      assert.equal(url.href, "wss://relay.invalid/v1/realtime?model=gpt-realtime-2.1-mini");
      queueMicrotask(() => this.emit({ type: "session.created" }));
    }
    emit(event) { this.onmessage({ data: JSON.stringify(event) }); }
    send(data) {
      request = JSON.parse(data);
      for (const value of [1, 2]) {
        this.emit({ type: "response.output_audio.delta", delta: Buffer.alloc(240, value).toString("base64") });
      }
      this.emit({ type: "response.done", response: { status: "completed" } });
    }
    close() { closed = true; }
  };
  const tts = require("../dist/cloud-api/openai/openai-tts").default;
  const { buffer, duration } = await tts("Hello");
  assert.equal(request.response.audio.output.voice, "marin");
  assert.equal(request.response.input[0].content[0].text, "Hello");
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.readUInt32LE(24), 24000);
  assert.equal(buffer.readUInt32LE(40), 480);
  assert.equal(buffer[44], 1);
  assert.equal(buffer[284], 2);
  assert.equal(duration, 10);
  assert.ok(closed);
});

test("Realtime rejects incomplete audio", async t => {
  const original = undici.WebSocket;
  t.after(() => { undici.WebSocket = original; });
  undici.WebSocket = class {
    constructor() { queueMicrotask(() => this.onclose()); }
    close() {}
  };
  await assert.rejects(realtimeSpeech(openai, "gpt-realtime", "marin", "Hello"), /closed/);
});

test("relay speech models keep MP3 API and voice overrides", async t => {
  process.env.OPENAI_VOICE_MODEL = "relay-tts";
  assert.deepEqual(openaiSpeechConfig(), { model: "relay-tts", voice: "nova", realtime: false });
  process.env.OPENAI_VOICE_TYPE = "custom";
  const path = require.resolve("../dist/cloud-api/openai/openai-tts");
  delete require.cache[path];
  const speech = t.mock.method(openai.audio.speech, "create", async () => null);
  await require(path).default("Hello");
  assert.deepEqual(speech.mock.calls[0].arguments[0], { model: "relay-tts", voice: "custom", input: "Hello" });
});
