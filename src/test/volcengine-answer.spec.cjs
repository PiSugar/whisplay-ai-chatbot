const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Readable } = require("node:stream");
const vm = require("node:vm");
const path = require("node:path");
const dist = process.env.WHISPLAY_TEST_DIST || path.resolve(__dirname, "../../dist");
const { createPlusSessionProvider } = require(path.join(dist, "cloud-api/plus-sessions"));

test("Doubao HTTP failures and interrupted streams release the HAT+ queue", { timeout: 3000 }, async () => {
  const source = require("node:fs").readFileSync(path.join(dist, "cloud-api/volcengine/volcengine-llm.js"), "utf8");
  const exports = {};
  let calls = 0;
  vm.runInNewContext(source, {
    exports, console, process: { env: { VOLCENGINE_DOUBAO_ACCESS_TOKEN: "fixture" } },
    require(id) {
      switch (id) {
        case "axios": return { async post() {
          calls++;
          if (calls === 1) throw { response: { status: 400 } };
          if (calls === 2) return { data: new Readable({ read() { this.destroy(new Error("reset")); } }) };
          return { data: Readable.from(['data: {"choices":[{"delta":{"content":"OK"}}]}\n']) };
        } };
        case "dotenv": return { config() {} };
        case "fs": return { writeFileSync() {} };
        case "../../config/llm-config": return { systemPrompt: "", shouldResetChatHistory: () => false, updateLastMessageTime() {} };
        case "../../utils": case "../../config/llm-tools": return {};
        case "../../utils/dir": return { chatHistoryDir: "." };
        case "../context-window": return { compactMessagesForContextWindow: async () => {} };
        default: return require(id);
      }
    },
  });
  const provider = createPlusSessionProvider(exports.default);
  let reply = "", ends = 0;
  const ask = () => provider.chatWithLLMStream([{ role: "user", content: "test" }], s => reply += s, () => ends++);
  await assert.rejects(ask(), /HTTP 400/);
  await assert.rejects(ask(), /stream failed/);
  await ask();
  assert.equal(reply, "OK");
  assert.equal(ends, 1);
});
