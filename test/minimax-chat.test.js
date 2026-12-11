const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Readable } = require("node:stream");
const { test } = require("node:test");
const axios = require("axios");

process.env.CLEAN_DATA_FOLDER_ON_START = "false";
process.env.MINIMAX_API_KEY = "test-key";
process.env.MINIMAX_LLM_MODEL = "MiniMax-M4";

const client = require("../dist/cloud-api/minimax/minimax-llm").default;
const { getModelContextWindow } = require("../dist/cloud-api/context-window");
const { llmFuncMap } = require("../dist/config/llm-tools");

const event = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\r\n\r\n`;

test("MiniMax-M4 replays streamed thinking with its tool call", async (t) => {
  const requests = [];
  const calls = [{ id: "call-clock", index: 0, type: "function",
    function: { name: "testClock", arguments: "{}" } }];
  llmFuncMap.testClock = async () => "12:00";
  t.after(() => { delete llmFuncMap.testClock; });
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (file, ...args) => {
    if (String(file).includes("minimax_chat_history_")) return;
    return write(file, ...args);
  });
  t.mock.method(axios, "post", async (_url, body) => {
    requests.push({ model: body.model, messages: structuredClone(body.messages) });
    if (requests.length > 1) {
      return { data: Readable.from([event({ content: "Noon." })]) };
    }
    const bytes = Buffer.from(event({ reasoning_content: "Check " })
      + event({ reasoning_content: "时间" }) + event({ tool_calls: calls }));
    const split = bytes.indexOf(Buffer.from("时")) + 1;
    return { data: Readable.from([bytes.subarray(0, split), bytes.subarray(split)]) };
  });

  const answers = [], thinking = [];
  await client.chatWithLLMStream([{ role: "user", content: "Time?" }],
    (part) => answers.push(part), () => {}, (part) => thinking.push(part));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].model, "MiniMax-M4");
  const [assistant, result] = requests[1].messages.slice(-2);
  assert.equal(assistant.content, "");
  assert.equal(assistant.reasoning_content, "Check 时间");
  assert.deepEqual(assistant.tool_calls, calls);
  assert.equal(result.tool_call_id, "call-clock");
  assert.equal(result.content, "12:00");
  assert.equal(answers.join(""), "Noon.");
  assert.equal(thinking.join(""), "Check 时间");
});

test("context compaction uses direct MiniMax model limits", async () => {
  for (const id of ["MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3"]) {
    assert.equal(await getModelContextWindow("minimax", id), 1_000_000);
  }
  assert.equal(await getModelContextWindow("minimax", "MiniMax-M4-custom"), 8_192);
});

test("a disconnected MiniMax stream ends once without executing partial tool calls", async (t) => {
  client.resetChatHistory();
  const calls = [{ id: "call-interrupted", index: 0, type: "function",
    function: { name: "interruptedTool", arguments: "{}" } }];
  const tool = t.mock.fn(async () => "unexpected");
  llmFuncMap.interruptedTool = tool;
  t.after(() => { delete llmFuncMap.interruptedTool; });
  t.mock.method(axios, "post", async () => ({
    data: Readable.from((async function* () {
      yield event({ tool_calls: calls });
      throw new Error("connection reset");
    })()),
  }));
  const end = t.mock.fn();
  await client.chatWithLLMStream([{ role: "user", content: "Hello" }], () => {}, end);
  assert.equal(end.mock.callCount(), 1);
  assert.equal(tool.mock.callCount(), 0);
});
