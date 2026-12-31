const assert = require("node:assert/strict");
const { test } = require("node:test");

for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]) {
  delete process.env[name];
  delete process.env[name.toLowerCase()];
}
process.env.AIAPI_NETWORK_API_KEY = "test-key";
process.env.AIAPI_NETWORK_LLM_MODEL = "deepseek-v4.1-flash";
process.env.AIAPI_NETWORK_USE_STREAM = "false";
process.env.CODING_LLM_MODEL = "";
process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";
// Settings of another service that the OpenAI SDK adds to every client.
process.env.OPENAI_ORG_ID = "org-other";
process.env.OPENAI_PROJECT_ID = "proj-other";
process.env.OPENAI_CUSTOM_HEADERS = "Authorization: Bearer other-key\nX-Other: secret";

const { getModelContextWindow } = require("../dist/cloud-api/context-window");
const client = require("../dist/cloud-api/aiapi-network/aiapi-network-llm").default;
const { createCodingModel } = require("../dist/core/app-studio/coding-model");

test("chat, summary, model list and App Studio send only the AI API key", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push([String(url), Object.fromEntries(new Headers(options.headers))]);
    if (String(url).endsWith("/models")) {
      return Response.json({ data: [{ id: "deepseek-v4.1-flash", context_length: 1000000 }] });
    }
    const { tools } = JSON.parse(options.body);
    const message = tools?.[0].function.name === "submit_app_title"
      ? { tool_calls: [{ id: "call_1", type: "function", function: { name: "submit_app_title", arguments: '{"title":"Clock"}' } }] }
      : { content: "ok" };
    return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] });
  });

  let text = "";
  await client.chatWithLLMStream([
    { role: "system", content: "context" }, { role: "user", content: "hello" },
  ], partial => { text += partial; }, () => {});
  assert.equal(text, "ok");
  assert.equal(await getModelContextWindow("aiapi-network", "deepseek-v4.1-flash"), 1000000);
  assert.equal(await client.summaryTextWithLLM("long text", "Summarize."), "ok");
  const model = createCodingModel("aiapi-network");
  assert.deepEqual(
    await model("Name it", [{ role: "user", content: "a clock" }], new AbortController().signal, "title"),
    { title: "Clock" },
  );

  const base = "https://api.aiapi.network/v1";
  assert.deepEqual(requests.map(([url]) => url), [
    `${base}/models`, `${base}/chat/completions`, `${base}/chat/completions`, `${base}/chat/completions`,
  ]);
  const [[, listHeaders], ...chat] = requests;
  assert.deepEqual(listHeaders, { authorization: "Bearer test-key" });
  for (const [, headers] of chat) {
    assert.deepEqual(headers, {
      accept: "application/json", authorization: "Bearer test-key", "content-type": "application/json",
    });
  }
});
