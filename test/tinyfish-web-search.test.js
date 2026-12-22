const assert = require("node:assert/strict");
const { test } = require("node:test");

process.env.WEB_SEARCH_ENABLED = "true";
process.env.WEB_SEARCH_PROVIDER = "tinyfish";
process.env.TINYFISH_API_KEY = "tf-test-key";
process.env.WEB_SEARCH_INCLUDE_IMAGES = "true";
process.env.WEB_SEARCH_MAX_RESULTS = "3";
for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) {
  delete process.env[name];
}

const { webSearchTools, formatTinyFishResults } = require("../dist/config/web-search");

const webSearch = webSearchTools.find((tool) => tool.function.name === "webSearch");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("webSearch calls TinyFish when WEB_SEARCH_PROVIDER=tinyfish", async (t) => {
  assert.ok(webSearch, "webSearch tool should be registered");
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    jsonResponse({
      query: "pi zero news",
      results: [
        { position: 1, title: "First", url: "https://a.example/1", snippet: "x".repeat(400), date: "2026-12-01" },
        { position: 2, title: "", url: "https://b.example/2", snippet: "short" },
        { position: 3, title: "No URL" },
        { position: 4, title: "Third", url: "https://c.example/3" },
        { position: 5, title: "Fourth", url: "https://d.example/4" },
      ],
    }),
  );

  const result = await webSearch.func({ query: "pi zero news" });

  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, "https://api.search.tinyfish.ai/");
  assert.equal(parsed.searchParams.get("query"), "pi zero news");
  assert.ok(!url.includes("tf-test-key"), "the key must not be in the URL");
  assert.equal(options.method, "GET");
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers["X-API-Key"], "tf-test-key");
  assert.equal(options.headers["X-TF-Client-Name"], "whisplay-ai-chatbot");
  assert.match(result, /\[1\] First\nURL: https:\/\/a\.example\/1\nContent: x{300}\.\.\.\nPublished: 2026-12-01/);
  assert.match(result, /\[2\] https:\/\/b\.example\/2\nURL: https:\/\/b\.example\/2\nContent: short/);
  assert.match(result, /\[3\] Third/);
  assert.doesNotMatch(result, /No URL|Fourth/);
});

test("TinyFish cuts long queries to the API limit", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => jsonResponse({ results: [] }));
  const result = await webSearch.func({ query: "q".repeat(2500) });
  const [url] = fetchMock.mock.calls[0].arguments;
  assert.equal(new URL(url).searchParams.get("query").length, 2000);
  assert.match(result, /No detailed results found\./);
});

test("TinyFish errors are reported as tool errors without the key", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ error: "bad key tf-test-key" }, 401));
  const result = await webSearch.func({ query: "q" });
  assert.match(result, /TinyFish API error: 401/);
  assert.doesNotMatch(result, /tf-test-key/);

  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }));
  assert.match(await webSearch.func({ query: "q" }), /TinyFish API error: 302/);

  t.mock.method(globalThis, "fetch", async () => jsonResponse({ detail: "proxy page" }));
  assert.match(await webSearch.func({ query: "q" }), /response has no results array/);
});

test("TinyFish has no image search tool", () => {
  assert.equal(webSearchTools.find((tool) => tool.function.name === "webImageSearch"), undefined);
});

test("formatTinyFishResults skips bad rows and caps the count", () => {
  const text = formatTinyFishResults(
    {
      results: [null, { url: 5 }, { title: 7, url: "https://x.example", snippet: 9 }, { title: "B", url: "https://y.example" }],
    },
    1,
  );
  assert.equal(text, "Search Results:\n\n[1] https://x.example\nURL: https://x.example\nContent:");
  assert.equal(formatTinyFishResults({ results: [] }), "No detailed results found.");
});

test("a malformed TinyFish key disables the tool and is never printed", () => {
  const { spawnSync } = require("node:child_process");
  for (const key of ["tf-SEC\nRETKEY", "tf-SEC\rRETKEY", "tf-SECRÉTKEY"]) {
    const child = spawnSync(
      process.execPath,
      ["-e", 'const t = require("./dist/config/web-search").webSearchTools; console.log(t.some((x) => x.function.name === "webSearch"));'],
      { cwd: require("node:path").join(__dirname, ".."), env: { ...process.env, TINYFISH_API_KEY: key }, encoding: "utf8" },
    );
    assert.equal(child.stdout.trim().split("\n").pop(), "false");
    assert.doesNotMatch(child.stdout + child.stderr, /RETKEY/);
  }
});
