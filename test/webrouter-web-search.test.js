const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webrouter-test-"));
const seen = path.join(dir, "seen.json");
const stub = path.join(dir, "uvx");
fs.writeFileSync(
  stub,
  `#!${process.execPath}
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
if (process.argv.includes("fail")) {
  process.stderr.write(JSON.stringify({ error: { type: "AllProvidersFailed", message: "every backend failed" } }));
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  provider: "nimble",
  results: [
    { title: "First", url: "https://a.example/1", description: "x".repeat(400), published_date: "2026-12-01" },
    { title: "Second", url: "https://b.example/2", description: "", content: "page text" },
    { title: "No URL", url: "" },
  ],
}));
`,
  { mode: 0o755 },
);

process.env.WEB_SEARCH_ENABLED = "true";
process.env.WEB_SEARCH_PROVIDER = "webrouter";
process.env.WEB_SEARCH_INCLUDE_IMAGES = "true";
process.env.WEBROUTER_UVX_PATH = stub;
process.env.TAVILY_API_KEY = "tvly-must-not-leak";
process.env.OPENAI_API_KEY = "sk-must-not-leak";
delete process.env.KEENABLE_API_KEY;

const { webSearchTools, webRouterEnv, webRouterArgs, formatWebRouterResults } = require("../dist/config/web-search");

const webSearch = webSearchTools.find((tool) => tool.function.name === "webSearch");

test("webSearch is registered for webrouter without any API key", () => {
  const modulePath = require.resolve("../dist/config/web-search");
  execFileSync(process.execPath, ["-e", `
    const { webSearchTools } = require(process.argv[1]);
    require("node:assert/strict").ok(webSearchTools.some(tool => tool.function.name === "webSearch"));
  `, modulePath], {
    cwd: dir,
    env: { WEB_SEARCH_ENABLED: "true", WEB_SEARCH_PROVIDER: "webrouter" },
  });
});

test("webSearch runs the WebRouter CLI keyless and formats its results", async () => {
  const result = await webSearch.func({ query: "pi zero news" });

  const { args, env } = JSON.parse(fs.readFileSync(seen, "utf8"));
  assert.deepEqual(args.slice(0, 8), ["--python", ">=3.11", "--from", "webrouter>=0.19,<0.20", "--with", "httpx[socks]", "webrouter", "search"]);
  assert.deepEqual(args.slice(-2), ["--", "pi zero news"]);
  assert.ok(args.includes("--no-data-apis"));
  assert.equal(args[args.indexOf("-n") + 1], "5");
  assert.equal(env.TAVILY_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.match(result, /^\[success\]Search Results:/);
  assert.match(result, /\[1\] First\nURL: https:\/\/a\.example\/1\nContent: x{300}\.\.\.\nPublished: 2026-12-01/);
  assert.match(result, /\[2\] Second\nURL: https:\/\/b\.example\/2\nContent: page text/);
  assert.doesNotMatch(result, /No URL/);
});

test("webSearch reports the CLI's error message", async () => {
  assert.match(await webSearch.func({ query: "fail" }), /^\[error\].*WebRouter search failed: every backend failed/);
});

test("a query starting with a dash is passed after --, not as a flag", () => {
  const args = webRouterArgs("-n 2 python");
  assert.deepEqual(args.slice(-2), ["--", "-n 2 python"]);
  assert.equal(args.indexOf("-n 2 python"), args.length - 1);
});

test("formatWebRouterResults keeps only http(s) links", () => {
  const out = formatWebRouterResults({ results: [
    { title: "rel", url: "/go/v1/x", description: "relative" },
    { title: "ok", url: "https://ok.example", description: "fine" },
  ] });
  assert.match(out, /\[1\] ok\nURL: https:\/\/ok\.example/);
  assert.doesNotMatch(out, /go\/v1/);
});

test("webRouterEnv keeps only the allowlist", () => {
  const env = webRouterEnv({ PATH: "/bin", HOME: "/h", HTTPS_PROXY: "http://p", TAVILY_API_KEY: "k", NIMBLE_API_KEY: "k" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", HTTPS_PROXY: "http://p" });
});

test("image search is not registered for WebRouter", () => {
  assert.equal(webSearchTools.some((tool) => tool.function.name === "webImageSearch"), false);
});

test("formatWebRouterResults handles an empty result list", () => {
  assert.equal(formatWebRouterResults({ results: [] }), "No detailed results found.");
});
