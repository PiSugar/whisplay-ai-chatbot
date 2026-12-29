const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { test } = require("node:test");
const axios = require("axios");

process.env.IMAGE_GENERATION_SERVER = "deftrouter";
process.env.DEFTROUTER_API_KEY = "test";
delete process.env.DEFTROUTER_IMAGE_EDITS;

const { addImageGenerationTools } = require("../dist/config/image-generation");
const { getLatestGenImg, setLatestCapturedImg } = require("../dist/utils/image");
const tools = [];
addImageGenerationTools(tools);
const generate = tools.find((tool) => tool.function.name === "generateImage").func;
const show = tools.find((tool) => tool.function.name === "showPreviouslyGeneratedImage").func;
const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8ISfHwMDAxAAGAA0EAQijE05aAAAAAElFTkSuQmCC";
const success = () => ({ data: { data: [{ b64_json: png }] } });

test("generateImage saves a decoded picture and edits only a selected result with opt-in", async (t) => {
  const post = t.mock.method(axios, "post", success);
  const prompt = "  纸船 ⛵ صباح الخير ".repeat(130);
  assert.equal(await generate({ prompt }), "[success]Image file saved.");
  const first = getLatestGenImg();
  t.after(() => fs.rm(first, { force: true }));
  assert.match(first, /\.png$/);
  assert.equal(await fs.readFile(first, "base64"), png);
  const [url, body, config] = post.mock.calls[0].arguments;
  assert.equal(url, "https://api.deftrouter.com/v1/images/generations");
  assert.deepEqual(body, { model: "seedream-5-5", prompt, resolution: "1K" });
  assert.equal(config.headers.Authorization, "Bearer test");
  assert.match(config.headers["Idempotency-Key"], /^[a-f0-9-]{36}$/);
  assert.equal(config.maxRedirects, 0);

  const edit = { prompt: "Make this image blue", withImageContext: true };
  await show();
  assert.match(await generate(edit), /^\[error\].*DEFTROUTER_IMAGE_EDITS/);
  process.env.DEFTROUTER_IMAGE_EDITS = "true";
  t.after(() => delete process.env.DEFTROUTER_IMAGE_EDITS);
  setLatestCapturedImg("camera.jpg");
  assert.match(await generate(edit), /^\[error\].*show/i);
  assert.equal(post.mock.callCount(), 1);

  await show();
  assert.equal(await generate(edit), "[success]Image file saved.");
  const second = getLatestGenImg();
  t.after(() => fs.rm(second, { force: true }));
  assert.notEqual(first, second);
  const [, editBody, editConfig] = post.mock.calls[1].arguments;
  assert.deepEqual(editBody, { ...body, prompt: edit.prompt, image_urls: ["data:image/png;base64," + png] });
  assert.notEqual(editConfig.headers["Idempotency-Key"], config.headers["Idempotency-Key"]);
  assert.equal(post.mock.callCount(), 2);
});

test("missing configuration and empty prompts never start a paid job", async (t) => {
  const post = t.mock.method(axios, "post", success);
  assert.match(await generate({ prompt: "  " }), /^\[error\].*prompt/);
  delete process.env.DEFTROUTER_API_KEY;
  t.after(() => { process.env.DEFTROUTER_API_KEY = "test"; });
  assert.match(await generate({ prompt: "A boat" }), /^\[error\].*DEFTROUTER_API_KEY/);
  assert.equal(post.mock.callCount(), 0);
});

test("an uncertain result or unreadable picture never retries or replaces the last image", async (t) => {
  const previous = getLatestGenImg();
  const post = t.mock.method(axios, "post", async () => { throw new Error("timeout"); });
  assert.match(await generate({ prompt: "A boat" }), /^\[error\].*History/);
  assert.equal(post.mock.callCount(), 1);
  post.mock.mockImplementation(() => ({ data: { data: [{ b64_json: "bm90IGFuIGltYWdl" }] } }));
  assert.match(await generate({ prompt: "A kite" }), /^\[error\]/);
  assert.equal(post.mock.callCount(), 2);
  assert.equal(getLatestGenImg(), previous);
});
