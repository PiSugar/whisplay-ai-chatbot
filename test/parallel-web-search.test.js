const assert = require("node:assert/strict");
const { test } = require("node:test");
const proxy = require("../dist/cloud-api/proxy-fetch");
const modulePath = require.resolve("../dist/config/web-search");

function load(env = {}) {
  const original = process.env;
  try {
    process.env = { WEB_SEARCH_PROVIDER: "parallel", WEB_SEARCH_INCLUDE_IMAGES: "true", ...env };
    delete require.cache[modulePath];
    return require(modulePath).webSearchTools;
  } finally {
    process.env = original;
  }
}

const legacy = (tools) => tools.find(tool => tool.function.name === "webSearch");
const query = "example garden trees";
const endpoint = "https://mcp.parallel.ai/mcp?tools=web_search";

test("Parallel is opt-in, needs no uvx and never registers image search", t => {
  const fetch = t.mock.method(proxy, "proxyFetch", assert.fail);
  assert.deepEqual(load({ WEB_SEARCH_ENABLED: "false" }), []);
  const names = tools => tools.map(tool => tool.function.name);
  assert.deepEqual(names(load({ WEB_SEARCH_PROVIDER: "" })), ["fetch_webpage", "web_search"]);
  assert.deepEqual(names(load({ WEBROUTER_UVX_PATH: "/missing/uvx" })),
    ["fetch_webpage", "web_search", "webSearch"]);
  assert.equal(fetch.mock.callCount(), 0);
});

function mockMcp(t, reply, sse = false) {
  const methods = [];
  t.mock.method(proxy, "proxyFetch", async (url, init) => {
    assert.equal(String(url), endpoint);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.ok(!headers.has("authorization") && !headers.has("cookie"));
    if (init.method === "DELETE") {
      methods.push("close:" + headers.get("mcp-session-id"));
      return new Response(null, { status: 204 });
    }
    assert.equal(init.method, "POST");
    const { id, method, params } = JSON.parse(init.body);
    if (sse && method !== "initialize") assert.equal(headers.get("mcp-session-id"), "fixture");
    methods.push(method);
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    let result;
    if (method === "initialize") {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" } };
    } else {
      assert.equal(method, "tools/call");
      assert.deepEqual(params, { name: "web_search", arguments: { objective: query, search_queries: [query] } });
      result = reply;
    }
    const message = { jsonrpc: "2.0", id, result };
    if (!sse) return Response.json(message);
    return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`,
      { headers: { "Content-Type": "text/event-stream", "mcp-session-id": "fixture" } });
  });
  return methods;
}

for (const sse of [false, true]) {
  test(`Parallel maps ${sse ? "SSE" : "JSON"} results and limits valid sources`, async t => {
    const data = { results: [
      { url: "javascript:void(0)" },
      { url: "https://user@private.example/" },
      { url: "https://[invalid" },
      { title: "First", url: "https://one.example/a", excerpts: ["Text", "x".repeat(400)] },
      { url: "http://two.example/b", excerpts: ["Second"] },
      { url: "https://three.example/c" },
    ] };
    const methods = mockMcp(t, sse
      ? { content: [{ type: "text", text: JSON.stringify(data) }] }
      : { content: [], structuredContent: data }, sse);
    const result = await legacy(load({ WEB_SEARCH_MAX_RESULTS: "2" })).func({ query });
    const expected = ["initialize", "notifications/initialized", "tools/call"];
    if (sse) expected.push("close:fixture");
    assert.deepEqual(methods, expected);
    assert.match(result, /^\[success\][\s\S]*First\nURL: https:\/\/one\.example\/a/);
    assert.match(result, /Text\s+x{250}/);
    assert.match(result, /URL: http:\/\/two\.example\/b\nSnippet: Second/);
    assert.doesNotMatch(result, /javascript|private\.example|invalid|three\.example|x{301}/);
  });
}

test("Parallel skips blank queries and treats an empty result list as success", async t => {
  const methods = mockMcp(t, { content: [], structuredContent: { results: [] } });
  const tool = legacy(load());
  assert.match(await tool.func({ query: "   " }), /^\[error\]/);
  assert.deepEqual(methods, []);
  assert.match(await tool.func({ query }), /^\[success\]No results found/);
});

test("Parallel rejects malformed results without returning remote text", async t => {
  const methods = mockMcp(t, { content: [{ type: "text", text: "private response" }] });
  const result = await legacy(load()).func({ query });
  assert.equal(methods.length, 3);
  assert.match(result, /^\[error\]/);
  assert.doesNotMatch(result, /private response/);
});

test("Parallel rejects redirects without retrying another endpoint", async t => {
  const fetch = t.mock.method(proxy, "proxyFetch", async () =>
    Response.redirect("https://mcp.parallel.ai/other", 307));
  assert.match(await legacy(load()).func({ query }), /^\[error\]/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("Parallel cancels a stalled request without falling back", async t => {
  const fetch = t.mock.method(proxy, "proxyFetch", (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const result = await legacy(load({ WEB_TOOL_TIMEOUT_MS: "30" })).func({ query });
  assert.match(result, /^\[error\].*timed out/i);
  assert.equal(fetch.mock.callCount(), 1);
});
