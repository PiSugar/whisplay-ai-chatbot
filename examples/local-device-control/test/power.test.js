const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPowerController } = require("../device-openai/power");
const { loadLanguages, buildCommandMap, setActiveLanguages } = require("../device-openai/language-config");

function fixture(languages) {
  let time = 0;
  let calls = 0;
  let callback = null;
  const controller = createPowerController({
    languages,
    now: () => time,
    schedule: fn => { callback = fn; return fn; },
    cancel: () => { callback = null; },
    poweroff: () => { calls++; },
  });
  return { controller, advance: ms => { time += ms; }, calls: () => calls,
    async fire() { callback?.(); callback = null; await Promise.resolve(); } };
}

test("shutdown needs two distinct phrases and only executes after the countdown", async () => {
  const f = fixture();
  assert.match(f.controller.handle("確認關機"), /沒有等待/);
  assert.match(f.controller.handle("請關機。"), /一分鐘/);
  assert.equal(f.calls(), 0);
  assert.match(f.controller.handle("確認關機"), /十二秒/);
  assert.equal(f.calls(), 0);
  await f.fire();
  assert.equal(f.calls(), 1);
});

test("ordinary speech clears the pending request; a confirmation cannot be replayed", async () => {
  const f = fixture();
  f.controller.handle("shutdown");
  assert.equal(f.controller.handle("What is my Wi-Fi?"), null);
  assert.match(f.controller.handle("confirm shutdown"), /no pending/);
  await f.fire();
  assert.equal(f.calls(), 0);
});

test("confirmation expires and quoted or incidental commands cannot trigger shutdown", async () => {
  const f = fixture();
  assert.equal(f.controller.handle("How do I say shutdown?"), null);
  f.controller.handle("請關機");
  f.advance(60_001);
  assert.match(f.controller.handle("確認關機"), /沒有等待/);
  await f.fire();
  assert.equal(f.calls(), 0);
});

test("cancel during the countdown prevents poweroff", async () => {
  const f = fixture();
  f.controller.handle("シャットダウンしてください");
  f.controller.handle("シャットダウンを確認");
  assert.match(f.controller.handle("シャットダウンをキャンセル"), /キャンセル/);
  await f.fire();
  assert.equal(f.calls(), 0);
});

const spanish = {
  commands: { request: ["apaga el equipo", "apagar", "apágalo"], confirm: ["confirmo el apagado"], cancel: ["cancela el apagado"] },
  replies: { request: "Para confirmar, di {confirm}.", expired: "Di {request} primero.",
    confirm: "Apagado confirmado.", cancel: "Apagado cancelado.", executing: "Apagando." },
};

test("a new language uses its own phrases, accents, punctuation and spoken replies", async () => {
  const f = fixture({ es: spanish });
  assert.equal(f.controller.handle("¿Apaga el equipo?"), "Para confirmar, di confirmo el apagado.");
  assert.equal(f.controller.handle("CONFIRMO EL APAGADO."), "Apagado confirmado.");
  assert.equal(f.controller.handle("cancela el apagado"), "Apagado cancelado.");
  assert.equal(f.controller.handle("APA\u0301GALO."), "Para confirmar, di confirmo el apagado.");
  f.controller.handle("cancela el apagado");
  await f.fire();
  assert.equal(f.calls(), 0);
  assert.equal(f.controller.handle("請關機"), null);
});

test("localized shutdown still requires independent confirmation and can execute once", async () => {
  const f = fixture({ es: spanish });
  assert.equal(f.controller.handle("confirmo el apagado"), "Di apaga el equipo primero.");
  f.controller.handle("apagar");
  f.controller.handle("confirmo el apagado");
  f.controller.handle("confirmo el apagado");
  await f.fire();
  await f.fire();
  assert.equal(f.calls(), 1);
});

test("local language file adds, replaces or disables defaults", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "whisplay-languages-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, "../device-openai/languages.default.json"), path.join(dir, "languages.default.json"));
  const file = path.join(dir, "languages.local.json");
  assert.deepEqual(Object.keys(loadLanguages(dir)), ["zh", "en", "ja"]);
  fs.writeFileSync(file, JSON.stringify({ languages: { es: spanish } }));
  assert.deepEqual(Object.keys(loadLanguages(dir)), ["zh", "en", "ja", "es"]);
  fs.writeFileSync(file, JSON.stringify({ languages: { en: spanish } }));
  assert.deepEqual(loadLanguages(dir).en, spanish);
  fs.writeFileSync(file, JSON.stringify({ includeDefaults: false, languages: { es: spanish } }));
  assert.deepEqual(Object.keys(loadLanguages(dir)), ["es"]);
  fs.writeFileSync(file, "not JSON");
  assert.throws(() => loadLanguages(dir));
});

test("empty, overlapping and incomplete command sets are refused", () => {
  assert.throws(() => buildCommandMap({}), /At least one/);
  assert.throws(() => buildCommandMap({ es: { ...spanish, commands: { ...spanish.commands, confirm: ["APAGAR!"] } } }), /Ambiguous/);
  assert.throws(() => buildCommandMap({ es: { ...spanish, commands: { ...spanish.commands, cancel: [] } } }), /non-empty phrases/);
  assert.throws(() => buildCommandMap({ es: { ...spanish, replies: {} } }), /must contain text/);
  assert.throws(() => buildCommandMap({ es: spanish, other: spanish }), /Ambiguous/);
});

test("the read-only command guide shows only the active configuration", async t => {
  const plugin = require("../device-status");
  const guide = plugin.activate({ env: { LLM_SERVER: "device-openai" } }).getTools()
    .find(tool => tool.function.name === "get_shutdown_commands");
  t.after(() => setActiveLanguages(null));
  assert.equal((await guide.func()).startsWith("[error]"), true);
  setActiveLanguages({ es: spanish });
  assert.deepEqual(JSON.parse((await guide.func()).slice("[success]".length)), { es: {
    request: "apaga el equipo", confirm: "confirmo el apagado", cancel: "cancela el apagado",
  } });
  assert.equal(plugin.activate({ env: { LLM_SERVER: "openai" } }).getTools().length, 2);
});

test("the same local command handler is available with any selected LLM provider", t => {
  const plugin = require("../device-status");
  t.after(() => setActiveLanguages(null));
  for (const llmServer of ["openai", "gemini", "anthropic", "ollama", "test", "whisplayim"]) {
    const provider = plugin.activate({ env: { LLM_SERVER: llmServer, LOCAL_DEVICE_COMMANDS_ENABLED: "true" } });
    assert.match(provider.matchLocalCommand("請關機").reply, /確認關機/);
    assert.match(provider.matchLocalCommand("取消關機").reply, /已取消/);
    assert.equal(provider.matchLocalCommand("What is the capital of Japan?"), null);
    assert(provider.getTools().some(tool => tool.function.name === "get_shutdown_commands"));
  }
  const disabled = plugin.activate({ env: { LLM_SERVER: "gemini" } });
  assert.equal(disabled.matchLocalCommand("請關機"), null);
});

test("device queries can be answered locally even without model tool calling", async () => {
  const { createLocalQueryMatcher } = require("../device-status/local-queries");
  const languages = loadLanguages();
  const match = createLocalQueryMatcher(languages, {
    readWifi: async () => ({ connected: true, ssid: "Test network", signalPercent: 77 }),
    readDevice: async () => ({ batteryPercent: 88, cpuTemperatureC: 42, uptimeMinutes: 90 }),
  });
  assert.match(await match("Wi-Fi status").reply, /Test network.*77/);
  assert.match(await match("裝置狀態").reply, /88.*42.*90/);
  assert.equal(match("What else is on the internet?"), null);
});

test("spoken brightness percentages and relative commands set conversation brightness only", () => {
  const { matchBrightnessCommand } = require("../device-status/brightness-commands");
  let percent = 100;
  const settings = { setConversationBrightness: value => { percent = value; return percent; },
    adjustConversationBrightness: delta => { percent += delta; return percent; } };
  assert.match(matchBrightnessCommand("螢幕亮度調到百分之八十。", settings).reply, /80/);
  assert.match(matchBrightnessCommand("brightness 10%", settings).reply, /10/);
  assert.match(matchBrightnessCommand("亮一點", settings).reply, /20/);
  assert.match(matchBrightnessCommand("明るさ80%にして", settings).reply, /80/);
  assert.equal(matchBrightnessCommand("電池剩下80%", settings), null);
  assert.equal(matchBrightnessCommand("brightness 200%", settings), null);
});
