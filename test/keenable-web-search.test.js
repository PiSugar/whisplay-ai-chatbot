const assert = require("node:assert/strict");
const { test } = require("node:test");

process.env.WEB_SEARCH_ENABLED = "true";
process.env.KEENABLE_API_KEY = "test-key";
process.env.WEB_SEARCH_INCLUDE_IMAGES = "true";
delete process.env.WEB_SEARCH_PROVIDER;
delete process.env.TAVILY_API_KEY;
for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) {
  delete process.env[name];
}

const {
  webSearchTools,
  resolveWebSearchProvider,
  formatKeenableResults,
} = require("../dist/config/web-search");

const webSearch = webSearchTools.find((tool) => tool.function.name === "webSearch");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("resolveWebSearchProvider keeps Tavily as the default", () => {
  assert.equal(resolveWebSearchProvider(undefined, "", ""), "tavily");
  assert.equal(resolveWebSearchProvider(undefined, "tvly-key", ""), "tavily");
  assert.equal(resolveWebSearchProvider(undefined, "tvly-key", "kn-key"), "tavily");
  assert.equal(resolveWebSearchProvider(undefined, "your_tavily_api_key", "kn-key"), "keenable");
  assert.equal(resolveWebSearchProvider(undefined, "", "kn-key"), "keenable");
  assert.equal(resolveWebSearchProvider(undefined, "", "your_keenable_api_key"), "tavily");
  assert.equal(resolveWebSearchProvider(" Keenable ", "tvly-key", ""), "keenable");
  assert.equal(resolveWebSearchProvider("bing", "", "kn-key"), "bing");
});

test("webSearch calls Keenable when only KEENABLE_API_KEY is set", async (t) => {
  assert.ok(webSearch, "webSearch tool should be registered");
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    jsonResponse({
      results: [
        { title: "First", url: "https://a.example/1", snippet: "x".repeat(400), published_at: "2026-12-01T00:00:00Z" },
        { title: "Second", url: "https://b.example/2", snippet: "short" },
        { title: "No URL" },
      ],
    }),
  );

  const result = await webSearch.func({ query: "pi zero news" });

  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "https://api.keenable.ai/v1/search");
  assert.equal(options.method, "POST");
  assert.equal(options.headers["X-API-Key"], "test-key");
  assert.deepEqual(JSON.parse(options.body), {
    query: "pi zero news",
    mode: "realtime",
    max_results: 5,
    snippet_max_length: 300,
    disable_cards: true,
  });
  assert.match(result, /^\[success\]Search Results:/);
  assert.match(result, /\[1\] First\nURL: https:\/\/a\.example\/1\nContent: x{300}\.\.\.\nPublished: 2026-12-01T00:00:00Z/);
  assert.match(result, /\[2\] Second\nURL: https:\/\/b\.example\/2\nContent: short/);
  assert.doesNotMatch(result, /No URL/);
});

test("webSearch reports an error for a 2xx response without results", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ detail: "unexpected" }));
  assert.match(await webSearch.func({ query: "q" }), /^\[error\].*no results array/);
});

test("webSearch reports Keenable HTTP errors", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ detail: "bad key" }, 401));
  assert.match(await webSearch.func({ query: "q" }), /^\[error\].*Keenable API error: 401/);
});

test("image search is not registered for Keenable", () => {
  assert.equal(webSearchTools.some((tool) => tool.function.name === "webImageSearch"), false);
});

test("formatKeenableResults handles an empty result list", () => {
  assert.equal(formatKeenableResults({ results: [] }), "No detailed results found.");
});
