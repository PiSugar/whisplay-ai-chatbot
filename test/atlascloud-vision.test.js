const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.CLEAN_DATA_FOLDER_ON_START = "false";
process.env.VISION_SERVER = "atlascloud";
process.env.ATLASCLOUD_API_KEY = "test-key";
delete process.env.ATLASCLOUD_VISION_MODEL;

test("describeImage sends the latest image to Atlas Cloud chat completions", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "atlascloud-vision-test-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const photo = path.join(workDir, "photo.jpg");
  fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const requests = [];
  t.mock.method(global, "fetch", async (url, options) => {
    requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) });
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "A red kite." } }] }),
      { headers: { "content-type": "application/json" } },
    );
  });

  const { addAtlascloudVisionTool } = require("../dist/cloud-api/atlascloud/atlascloud-vision");
  const { setLatestCapturedImg } = require("../dist/utils/image");
  setLatestCapturedImg(photo);

  const tools = [];
  addAtlascloudVisionTool(tools);
  const describe = tools.find((tool) => tool.function.name === "describeImage").func;
  const result = await describe({ prompt: "What is in this image?" });

  assert.equal(result, "[success]A red kite.");
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.url, "https://api.atlascloud.ai/v1/chat/completions");
  assert.equal(request.body.model, "google/gemini-3.1-flash-lite");
  const [text, image] = request.body.messages[0].content;
  assert.deepEqual(text, { type: "text", text: "What is in this image?" });
  assert.equal(image.image_url.url, "data:image/jpeg;base64,/9j/2Q==");

  const png = path.join(workDir, "drawing.png");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  fs.writeFileSync(png, pngBytes);
  setLatestCapturedImg(png);
  await describe({ prompt: "Describe the drawing" });
  assert.equal(requests[1].body.messages[0].content[1].image_url.url,
    `data:image/png;base64,${pngBytes.toString("base64")}`);
});
