const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { test } = require("node:test");
const axios = require("axios");

process.env.IMAGE_GENERATION_SERVER = "martllm";
process.env.MARTLLM_API_KEY = "test-key";
delete process.env.MARTLLM_IMAGE_MODEL;

const { addImageGenerationTools } = require("../dist/config/image-generation");
const { getLatestGenImg } = require("../dist/utils/image");
const tools = [];
addImageGenerationTools(tools);
const generate = tools.find((tool) => tool.function.name === "generateImage").func;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

test("generateImage saves the inline picture with its own extension and the configured model", async (t) => {
  for (const [model, bytes, ext] of [
    ["", png, "png"],
    ["black-forest-labs/flux-2-dev", jpeg, "jpg"],
  ]) {
    const post = t.mock.method(axios, "post", async () => ({
      data: { data: [{ b64_json: bytes.toString("base64") }] },
    }));
    process.env.MARTLLM_IMAGE_MODEL = model;
    assert.equal(await generate({ prompt: "A red kite" }), "[success]Image file saved.");
    const [url, payload, config] = post.mock.calls.at(-1).arguments;
    assert.equal(url, "https://api.martllm.com/v1/images/generations");
    assert.deepEqual(payload, {
      model: model || "google/nano-banana-3",
      prompt: "A red kite",
      n: 1,
      response_format: "b64_json",
    });
    assert.equal(config.headers.Authorization, "Bearer test-key");
    assert.ok(config.timeout >= 600_000);
    assert.equal(config.maxRedirects, 0);
    const file = getLatestGenImg();
    t.after(() => fs.unlink(file));
    assert.match(file, new RegExp(`martllm-image-.*\\.${ext}$`));
    assert.deepEqual(await fs.readFile(file), bytes);
    post.mock.restore();
  }
});

test("generateImage downloads a MartLLM file link with the key and ignores other hosts", async (t) => {
  const link = "https://api.martllm.com/v1/files/file_abc/content";
  t.mock.method(axios, "post", async () => ({ data: { data: [{ url: link }] } }));
  const get = t.mock.method(axios, "get", async () => ({ data: jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.length) }));
  assert.equal(await generate({ prompt: "A kite" }), "[success]Image file saved.");
  const [url, config] = get.mock.calls[0].arguments;
  assert.equal(url, link);
  assert.equal(config.headers.Authorization, "Bearer test-key");
  assert.equal(config.responseType, "arraybuffer");
  const file = getLatestGenImg();
  t.after(() => fs.unlink(file));
  assert.deepEqual(await fs.readFile(file), jpeg);

  axios.post.mock.mockImplementation(async () => ({ data: { data: [{ url: "https://example.com/a.png" }] } }));
  assert.match(await generate({ prompt: "A kite" }), /^\[error\]No image was generated/);
  assert.equal(get.mock.callCount(), 1);
});

test("generateImage returns API failures without resubmitting", async (t) => {
  const latest = getLatestGenImg();
  const post = t.mock.method(axios, "post", async () => {
    throw new axios.AxiosError("Payment Required", "ERR_BAD_REQUEST", {}, null, {
      status: 402,
      data: { error: { type: "insufficient_credits", code: "insufficient_credits", message: "Balance is too low" } },
    });
  });
  assert.match(await generate({ prompt: "A kite" }), /^\[error\].*Balance is too low/);
  assert.match(await generate({ prompt: "Edit it", withImageContext: true }), /^\[error\]/);
  delete process.env.MARTLLM_API_KEY;
  assert.match(await generate({ prompt: "A kite" }), /^\[error\].*MARTLLM_API_KEY/);
  process.env.MARTLLM_API_KEY = "test-key";
  assert.equal(post.mock.callCount(), 1);
  assert.equal(getLatestGenImg(), latest);
});
