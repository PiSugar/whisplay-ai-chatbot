const assert = require("node:assert/strict");
const { test } = require("node:test");
const { getModelContextWindow } = require("../dist/cloud-api/context-window");
const proxy = require("../dist/cloud-api/proxy-fetch");
const { stimulateStreamResponse } = require("../dist/config/common");

test("direct response chunks preserve spacing and finish exactly once", async () => {
  const events = [];
  const content = "one two three four five  六\n七";
  await stimulateStreamResponse({
    content,
    partialCallback: text => events.push(text),
    endResolve: () => events.push("resolved"),
    endCallback: () => events.push("ended"),
  });
  assert.deepEqual(events.slice(-2), ["resolved", "ended"]);
  assert.equal(events.slice(0, -2).join(""), content);
});

test("context discovery retries errors and missing limits, then caches success", async () => {
  let calls = 0;
  const resolve = async () => {
    calls++;
    if (calls === 1) throw new Error("offline");
    if (calls === 2) return undefined;
    return 128000;
  };
  for (const expected of [8192, 8192, 128000, 128000]) {
    assert.equal(await getModelContextWindow("test", "recovery", resolve), expected);
  }
  assert.equal(calls, 3);
});

const model = "test/catalog-model";
const catalogs = {
  "cheaper-inference": { id: model, context_length: 128000 },
  infer: { tiers: { "low-cost": { selector: model } }, runtime: { max_context_tokens: 128000 } },
  straitly: { id: model, context: 128000 },
  hopscotch: { id: model, uniblock: { context_window_tokens: 128000 } },
  atlara: { model_id: model, context_window: 128000 },
  requesty: { id: model, context_window: "128000" },
  openrouter: { id: model, context_length: 128000 },
  atlascloud: { id: model, input_modalities: [{ supported_inputs: { max_context_length: { value: 128000 } } }] },
  bf16: { id: model, context_window: 128000 },
  trustedrouter: { id: model, context_length: 128000 },
  "aiapi-network": { id: model, context_length: 128000 },
};

for (const [provider, entry] of Object.entries(catalogs)) {
  test(`${provider} chat retries a failed or incomplete catalog until the model is found`, async t => {
    const prefix = provider.toUpperCase().replaceAll("-", "_");
    process.env[`${prefix}_API_KEY`] = "test-key";
    process.env[`${prefix}_LLM_MODEL`] = model;
    process.env[`${prefix}_USE_STREAM`] = "false";
    process.env.CONTEXT_AUTO_COMPACT_ENABLED = "true";

    let turn = 0;
    const lookups = [];
    let replies = 0;
    t.mock.method(proxy, "proxyFetch", async (input) => {
      const url = new URL(input.url ?? input);
      if (url.pathname.endsWith("/chat/completions")) {
        replies++;
        return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
      }
      // Requesty's managed catalog can be unavailable while its model catalog works.
      if (url.pathname.endsWith("/managed")) return Response.json({}, { status: 503 });
      lookups.push(turn);
      const key = ["straitly", "infer"].includes(provider) ? "models" : "data";
      if (turn === 1) return Response.json({ [key]: [entry] }, { status: 429 });
      if (turn === 2) return Response.json({ [key]: [{ id: "other", model_id: "other" }] });
      return Response.json({ [key]: [entry] });
    });

    const client = require(`../dist/cloud-api/${provider}/${provider}-llm`).default;
    for (turn = 1; turn <= 4; turn++) {
      // Supply context on the first turn so compaction consults the model limit.
      await client.chatWithLLMStream([
        { role: "system", content: "context" }, { role: "user", content: "hello" },
      ], () => {}, () => {});
    }
    assert.equal(replies, 4);
    assert.deepEqual(lookups, [1, 2, 3]);
    assert.equal(await getModelContextWindow(provider, model), 128000);
  });
}
