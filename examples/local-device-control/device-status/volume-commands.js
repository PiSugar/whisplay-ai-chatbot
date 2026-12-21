const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { normalize } = require("../device-openai/language-config");
const { parsePercent } = require("./brightness-commands");

const relative = [
  ["zh", 10, ["大聲一點", "大声一点", "聲音大一點", "声音大一点", "音量大一點", "音量大一点", "音量提高一點", "音量提高一点", "喇叭大聲一點", "調大聲一點", "大聲點", "大声点", "音量調大一點", "音量调大一点"]],
  ["zh", -10, ["小聲一點", "小声一点", "聲音小一點", "声音小一点", "音量小一點", "音量小一点", "音量降低一點", "音量降低一点", "喇叭小聲一點", "調小聲一點", "小聲點", "小声点", "音量調小一點", "音量调小一点"]],
  ["en", 10, ["louder", "make it louder", "turn it up", "volume up", "turn up the volume", "increase the volume", "a little louder", "a bit louder", "turn the volume up"]],
  ["en", -10, ["quieter", "make it quieter", "turn it down", "volume down", "turn down the volume", "decrease the volume", "a little quieter", "a bit quieter", "turn the volume down"]],
  ["ja", 10, ["音量を上げて", "音量上げて", "音量を少し上げて", "もう少し大きくして", "音を大きくして", "もっと大きくして"]],
  ["ja", -10, ["音量を下げて", "音量下げて", "音量を少し下げて", "もう少し小さくして", "音を小さくして", "もっと小さくして"]],
];

const queries = [
  ["zh", /^(?:請問|请问)?(?:現在|现在|目前)?(?:喇叭|揚聲器|扬声器)?(?:的)?(?:音量|聲音大小|声音大小)(?:是)?(?:多少|多大|幾趴|几趴|幾%|几%)$/u],
  ["en", /^(?:what(?:'s| is) (?:the |my )?(?:current )?(?:speaker )?volume|how loud is (?:the |my )?speaker)$/u],
  ["ja", /^(?:今の|現在の)?音量(?:は|を)?(?:いくつ|何パーセント|どのくらい|教えて)(?:ですか)?$/u],
];

const absolute = [
  ["zh", /^(?:請|请)?(?:幫我|帮我)?(?:把|將|将)?(?:喇叭|揚聲器|扬声器)?(?:的)?(?:音量|聲音|声音|喇叭)(?:調整?到|調成|調為|調至|调到|调成|调为|调至|設定為|设置为|設為|设为|調大到|調小到|[調调])?(?:百分之)?([\d〇零一二兩两三四五六七八九十百]+)(?:%|趴)?$/u],
  ["en", /^(?:please )?(?:set |change |turn )?(?:the |my )?(?:speaker )?volume(?: to| at)? (\d{1,3})(?:\s*%| percent)?$/u],
  ["ja", /^(?:スピーカーの)?音量(?:を)?([\d〇零一二三四五六七八九十百]+)(?:%|パーセント)(?:にして|にしてください|に設定して)?$/u],
];

function response(language, percent, query = false) {
  if (language === "zh") return query ? `目前喇叭音量是百分之${percent}。` : `喇叭音量已調整為百分之${percent}。`;
  if (language === "ja") return query ? `現在の音量は${percent}パーセントです。` : `音量を${percent}パーセントにしました。`;
  return query ? `The speaker volume is ${percent} percent.` : `Speaker volume set to ${percent} percent.`;
}

function failure(language) {
  if (language === "zh") return "目前無法控制喇叭音量。";
  if (language === "ja") return "現在、音量を調整できません。";
  return "Speaker volume is currently unavailable.";
}

function matchVolumeCommand(text, volume) {
  if (typeof text !== "string") return null;
  const normalized = normalize(text);
  const relativeText = normalized.replace(/^(?:please |請|请|幫我|帮我|再)/u, "").replace(/^(?:再)/u, "");
  const execute = (language, operation, query = false) => {
    try {
      return { reply: response(language, operation(), query) };
    } catch (error) {
      console.warn("[DeviceControl] Volume command failed:", error.message);
      return { reply: failure(language) };
    }
  };
  for (const [language, delta, phrases] of relative) {
    if (phrases.includes(relativeText)) {
      return execute(language, () => volume.set(Math.max(0, Math.min(100, volume.get() + delta))));
    }
  }
  for (const [language, pattern] of queries) {
    if (pattern.test(normalized)) return execute(language, () => volume.get(), true);
  }
  for (const [language, pattern] of absolute) {
    const match = normalized.match(pattern);
    if (!match) continue;
    const percent = parsePercent(match[1]);
    if (Number.isInteger(percent) && percent >= 0 && percent <= 100) {
      return execute(language, () => volume.set(percent));
    }
  }
  return null;
}

function createVolumeController(backend, settingsPath = path.join(os.homedir(), ".whisplay-volume-settings.json")) {
  const get = () => Math.round(backend.getCurrentLogPercent());
  const set = percent => {
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
      throw new Error("Volume must be an integer from 0 to 100");
    }
    backend.setVolumeByAmixer(percent, false);
    const actual = get();
    try {
      const temporary = settingsPath + ".tmp";
      fs.writeFileSync(temporary, JSON.stringify({ percent: actual }) + "\n", { mode: 0o600 });
      fs.renameSync(temporary, settingsPath);
    } catch (error) {
      console.warn("[DeviceControl] Could not save volume preference:", error.message);
    }
    return actual;
  };
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath, "utf8")).percent;
    if (Number.isInteger(saved) && saved >= 0 && saved <= 100) {
      backend.setVolumeByAmixer(saved, false);
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[DeviceControl] Could not restore volume preference:", error.message);
  }
  return { get, match: text => matchVolumeCommand(text, { get, set }) };
}

module.exports = { createVolumeController, matchVolumeCommand };
