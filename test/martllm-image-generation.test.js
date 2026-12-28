const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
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

// 2x2 red pictures made with Pillow: they decode in full, so they are saved.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8ISfHwMDAxAAGAA0EAQijE05aAAAAAElFTkSuQmCC",
  "base64",
);
const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDgKKKK+eP2E//Z",
  "base64",
);
const webp = Buffer.from("UklGRjoAAABXRUJQVlA4IC4AAACwAQCdASoCAAIAAUAmJaACdLoABDAAAP7x3I/4DdfFtMv/vYL/3YL/3YL/WwAA", "base64");
// Marker-only files: the right start and end bytes, no picture inside. Pillow can't open them, so they are refused.
const markerPng = Buffer.from("89504e470d0a1a0a0000000049454e44ae426082", "hex");
const markerJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const markerWebp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([4, 0, 0, 0]), Buffer.from("WEBP")]);
const arrayBuffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);

test("generateImage saves the inline picture with its own extension and the configured model", async (t) => {
  for (const [model, bytes, ext] of [
    ["", png, "png"],
    ["black-forest-labs/flux-2-dev", jpeg, "jpg"],
    ["google/nano-banana-3", webp, "webp"],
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
  const get = t.mock.method(axios, "get", async () => ({ data: arrayBuffer(jpeg) }));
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

test("generateImage rejects an HTML page or malformed data, writes no file and keeps the previous image", async (t) => {
  t.mock.method(axios, "post", async () => ({ data: { data: [{ b64_json: jpeg.toString("base64") }] } }));
  assert.equal(await generate({ prompt: "A kite" }), "[success]Image file saved.");
  const previous = getLatestGenImg();
  t.after(() => fs.unlink(previous));
  const dir = path.dirname(previous);
  const before = (await fs.readdir(dir)).sort();

  const link = "https://api.martllm.com/v1/media/artifacts/abc/0";
  const html = Buffer.from("<!doctype html><html><body>Bad gateway</body></html>");
  const downloads = [html, markerPng, markerJpeg, markerWebp, png.subarray(0, png.length - 20)];
  const get = t.mock.method(axios, "get", async () => ({ data: arrayBuffer(downloads.shift()) }));
  const answers = [
    { url: link }, // an HTML error page served with HTTP 200
    { url: link }, // a downloaded marker-only PNG
    { url: link }, // a downloaded marker-only JPEG
    { url: link }, // a downloaded marker-only WebP
    { url: link }, // a downloaded PNG cut short
    { b64_json: "not base64 at all!" }, // characters base64 has no place for
    { b64_json: html.toString("base64") }, // valid base64 that is not an image
    { b64_json: markerPng.toString("base64") },
    { b64_json: markerJpeg.toString("base64") },
    { b64_json: markerWebp.toString("base64") },
    { b64_json: png.subarray(0, png.length - 20).toString("base64") }, // a PNG cut short
    { b64_json: jpeg.subarray(0, 300).toString("base64") }, // a JPEG cut short
  ];
  for (const answer of answers) {
    axios.post.mock.mockImplementation(async () => ({ data: { data: [answer] } }));
    assert.match(await generate({ prompt: "A kite" }), /^\[error\]Image generation failed: /);
    assert.equal(getLatestGenImg(), previous);
    assert.deepEqual((await fs.readdir(dir)).sort(), before);
  }
  assert.equal(get.mock.callCount(), 5);
});

test("generateImage says so and saves nothing when python3 with Pillow can't be found", async (t) => {
  const previous = getLatestGenImg();
  t.mock.method(axios, "post", async () => ({ data: { data: [{ b64_json: png.toString("base64") }] } }));
  const pathEnv = process.env.PATH;
  process.env.PATH = "";
  t.after(() => (process.env.PATH = pathEnv));
  assert.match(await generate({ prompt: "A kite" }), /^\[error\]Image generation failed: python3 with Pillow is needed/);
  assert.equal(getLatestGenImg(), previous);
});
