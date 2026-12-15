const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";
process.env.USE_CAPTURED_IMAGE_IN_CHAT = "true";

let respond;
const sdk = require("openai");
require.cache[require.resolve("openai")].exports = {
  ...sdk,
  OpenAI: class {
    chat = { completions: { create: params => respond(params) } };
  },
};

const { llmFuncMap } = require("../dist/config/llm-tools");
const { setPendingCapturedImgForChat } = require("../dist/utils/image");

for (const provider of ["requesty", "openrouter"]) {
  const prefix = provider.toUpperCase();
  process.env[`${prefix}_API_KEY`] = "test";
  process.env[`${prefix}_USE_STREAM`] = "false";
  process.env[`${prefix}_MAX_MESSAGES_LENGTH`] = "1";
  const client = require(`../dist/cloud-api/${provider}/${provider}-llm`).default;

  for (const scenario of ["slow tool", "photo follow-up", "malformed arguments"]) {
    test(`${provider}: ${scenario}`, async t => {
      client.resetChatHistory();
      const requests = [];
      let invocations = 0;
      llmFuncMap.routerTestTool = async () => {
        invocations++;
        if (scenario === "slow tool") {
          const tomorrow = Date.now() + 86400000;
          t.mock.method(Date, "now", () => tomorrow);
        }
        return "[success]ok";
      };
      t.after(() => { delete llmFuncMap.routerTestTool; });
      if (scenario === "photo follow-up") {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-photo-"));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const image = path.join(dir, "capture.png");
        fs.writeFileSync(image, "photo");
        setPendingCapturedImgForChat(image);
      }
      respond = async ({ messages }) => {
        requests.push(messages);
        const reply = requests.length === 1 ? {
          content: null,
          tool_calls: [{
            id: "call_1",
            type: "function",
            function: {
              name: "routerTestTool",
              arguments: scenario === "malformed arguments" ? '{"x":' : "{}",
            },
          }],
        } : { content: "Done." };
        return { choices: [{ message: reply }] };
      };
      const run = text => client.chatWithLLMStream(
        [{ role: "user", content: text }], () => {}, () => {},
      );
      await run("question");
      assert.equal(requests.length, 2);
      const followUp = requests[1];
      assert.deepEqual(followUp.map(m => m.role), ["system", "user", "assistant", "tool"]);
      assert.equal(followUp[2].tool_calls[0].id, followUp[3].tool_call_id);
      assert.equal(invocations, scenario === "malformed arguments" ? 0 : 1);
      if (scenario === "malformed arguments") assert.match(followUp[3].content, /invalid JSON/i);
      if (scenario === "photo follow-up") {
        assert.deepEqual(requests[0][1].content, [
          { type: "text", text: "question" },
          { type: "image_url", image_url: { url: "data:image/png;base64,cGhvdG8=" } },
        ]);
        assert.deepEqual(followUp[1].content, requests[0][1].content);
        await run("next question");
        assert.equal(requests[2][1].content, "next question");
      }
    });
  }
}
