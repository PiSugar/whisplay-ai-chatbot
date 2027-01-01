const assert = require("node:assert/strict");
const { test } = require("node:test");
const proxy = require("../dist/cloud-api/proxy-fetch");
const { codingModelName, compatibleProviders } = require("../dist/core/app-studio/coding-model-config");

const path = require.resolve("../dist/cloud-api/infron/infron-llm");
function loadProvider() {
  delete require.cache[path];
  return require(path).default;
}

process.env.OPENAI_API_KEY = "other-provider";
process.env.OPENAI_ORG_ID = "other-organization";
process.env.OPENAI_PROJECT_ID = "other-project";
process.env.CONTEXT_AUTO_COMPACT_ENABLED = "false";
delete process.env.INFRON_LLM_MODEL;
delete process.env.INFRON_USE_STREAM;
delete process.env.CODING_LLM_MODEL;

test("Infron never borrows OpenAI credentials", async t => {
  delete process.env.INFRON_API_KEY;
  const fetch = t.mock.method(proxy, "proxyFetch", async () => assert.fail("unexpected HTTP request"));
  const client = loadProvider();
  const parts = [];
  await client.chatWithLLMStream([], part => parts.push(part), () => parts.push("end"));
  assert.match(parts[0], /INFRON_API_KEY/);
  assert.deepEqual(parts.slice(1), ["end"]);
  assert.equal(await client.summaryTextWithLLM("original", "summarize"), "original");
  assert.equal(fetch.mock.callCount(), 0);
});

test("Infron shares a qualified model ID with HAT Plus and streams Chat Completions", async t => {
  process.env.INFRON_API_KEY = "infron-test";
  const model = "openai/gpt-4o-mini";
  const baseURL = "https://llm.onerouter.pro/v1";
  assert.deepEqual(compatibleProviders.get("infron"), ["INFRON_API_KEY", baseURL]);
  assert.equal(codingModelName("infron"), model);
  const requests = [];
  t.mock.method(proxy, "proxyFetch", async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.headers.has("openai-organization"), false);
    assert.equal(request.headers.has("openai-project"), false);
    requests.push({ url: request.url, key: request.headers.get("authorization"), body: await request.json() });
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const client = loadProvider();
  const parts = [];
  await client.chatWithLLMStream(
    [{ role: "user", content: "test" }],
    part => parts.push(part),
    () => parts.push("end"),
  );
  assert.deepEqual(parts, ["ok", "end"]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${baseURL}/chat/completions`);
  assert.equal(requests[0].key, "Bearer infron-test");
  assert.equal(requests[0].body.model, model);
  assert.equal(requests[0].body.stream, true);
});
