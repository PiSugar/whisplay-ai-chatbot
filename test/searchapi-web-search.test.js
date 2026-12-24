const assert = require("node:assert/strict");
const { test } = require("node:test");

process.env.WEB_SEARCH_ENABLED = "true";
process.env.WEB_SEARCH_PROVIDER = "searchapi";
process.env.SEARCHAPI_API_KEY = "sa-test-key";
process.env.WEB_SEARCH_INCLUDE_IMAGES = "true";
process.env.WEB_SEARCH_MAX_RESULTS = "3";
for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) {
  delete process.env[name];
}

const { webSearchTools, formatSearchApiResults } = require("../dist/config/web-search");

const webSearch = webSearchTools.find((tool) => tool.function.name === "webSearch");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("webSearch calls SearchApi when WEB_SEARCH_PROVIDER=searchapi", async (t) => {
  assert.ok(webSearch, "webSearch tool should be registered");
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    jsonResponse({
      search_metadata: { status: "Success" },
      organic_results: [
        { position: 1, title: "First", link: "https://a.example/1", domain: "a.example", snippet: "x".repeat(400), date: "Dec 1, 2026" },
        { position: 2, title: "Second", link: "https://www.google.com/goto?url=CAESabc", domain: "b.example", snippet: "short" },
        { position: 3, title: "No link", domain: "c.example" },
        { position: 4, title: "", link: "https://d.example/4", domain: "d.example" },
        { position: 5, title: "Fifth", link: "https://e.example/5" },
      ],
    }),
  );

  const result = await webSearch.func({ query: "pi zero news" });

  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, "https://www.searchapi.io/api/v1/search");
  assert.equal(parsed.searchParams.get("engine"), "google");
  assert.equal(parsed.searchParams.get("q"), "pi zero news");
  assert.equal(parsed.searchParams.get("num"), null);
  assert.ok(!url.includes("sa-test-key"), "the key must not be in the URL");
  assert.equal(options.method, "GET");
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers.Authorization, "Bearer sa-test-key");
  assert.match(result, /\[1\] First\nURL: https:\/\/a\.example\/1\nContent: x{300}\.\.\.\nPublished: Dec 1, 2026/);
  assert.match(result, /\[2\] Second\nURL: https:\/\/www\.google\.com\/goto\?url=CAESabc\nSource: b\.example\nContent: short/);
  assert.match(result, /\[3\] d\.example\nURL: https:\/\/d\.example\/4\nContent:/);
  assert.doesNotMatch(result, /No link|Fifth/);
  assert.doesNotMatch(result, /Source: a\.example/);
});

test("SearchApi zero-result answers are not errors", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ error: "Google didn't return any results." }));
  assert.match(await webSearch.func({ query: "q" }), /No detailed results found\./);

  t.mock.method(globalThis, "fetch", async () => jsonResponse({ search_metadata: { status: "Success" } }));
  assert.match(await webSearch.func({ query: "q" }), /No detailed results found\./);
});

test("SearchApi errors are reported as tool errors without the key", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ error: "Invalid API key." }, 401));
  const result = await webSearch.func({ query: "q" });
  assert.match(result, /SearchApi error: 401/);
  assert.doesNotMatch(result, /sa-test-key/);

  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }));
  assert.match(await webSearch.func({ query: "q" }), /SearchApi error: 302/);

  t.mock.method(globalThis, "fetch", async () => jsonResponse({ error: "Engine is temporarily unavailable." }));
  assert.match(await webSearch.func({ query: "q" }), /SearchApi error: Engine is temporarily unavailable\./);

  t.mock.method(globalThis, "fetch", async () => jsonResponse({ detail: "proxy page" }));
  assert.match(await webSearch.func({ query: "q" }), /response has no organic_results array/);
});

test("SearchApi has no image search tool", () => {
  assert.equal(webSearchTools.find((tool) => tool.function.name === "webImageSearch"), undefined);
});

test("formatSearchApiResults skips bad rows and caps the count", () => {
  const text = formatSearchApiResults(
    {
      organic_results: [null, { link: 5 }, { title: 7, link: "https://x.example", snippet: 9 }, { title: "B", link: "https://y.example" }],
    },
    1,
  );
  assert.equal(text, "Search Results:\n\n[1] https://x.example\nURL: https://x.example\nContent:");
  assert.equal(formatSearchApiResults({ organic_results: [] }), "No detailed results found.");
});

test("a malformed SearchApi key disables the tool and is never printed", () => {
  const { spawnSync } = require("node:child_process");
  for (const key of ["sa-SEC\nRETKEY", "sa-SEC\rRETKEY", "sa-SECRÉTKEY"]) {
    const child = spawnSync(
      process.execPath,
      ["-e", 'const t = require("./dist/config/web-search").webSearchTools; console.log(t.some((x) => x.function.name === "webSearch"));'],
      { cwd: require("node:path").join(__dirname, ".."), env: { ...process.env, SEARCHAPI_API_KEY: key }, encoding: "utf8" },
    );
    assert.equal(child.stdout.trim().split("\n").pop(), "false");
    assert.doesNotMatch(child.stdout + child.stderr, /RETKEY/);
  }
});
