const fs = require("node:fs");
const path = require("node:path");

const actions = ["request", "confirm", "cancel"];
const replyNames = ["request", "expired", "confirm", "cancel", "executing"];
let activeLanguages = null;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalize(text) {
  const cleaned = text.normalize("NFKC").toLowerCase().trim()
    .replace(/^[¿¡]+/u, "").replace(/\p{Terminal_Punctuation}+$/u, "").trim();
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cleaned)
    ? cleaned.replace(/\s+/gu, "") : cleaned.replace(/\s+/gu, " ");
}

function loadLanguages(directory = __dirname) {
  const defaults = JSON.parse(fs.readFileSync(path.join(directory, "languages.default.json"), "utf8"));
  const localPath = path.join(directory, "languages.local.json");
  let local;
  try {
    local = JSON.parse(fs.readFileSync(localPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return defaults;
    throw error;
  }
  if (!isObject(local) || !isObject(local.languages) ||
      (local.includeDefaults !== undefined && typeof local.includeDefaults !== "boolean")) {
    throw new Error("languages.local.json must contain a languages object and an optional boolean includeDefaults");
  }
  return { ...(local.includeDefaults === false ? {} : defaults), ...local.languages };
}

function buildCommandMap(languages) {
  if (!isObject(languages) || Object.keys(languages).length === 0) {
    throw new Error("At least one shutdown language is required");
  }
  const phrases = new Map();
  for (const [language, config] of Object.entries(languages)) {
    if (!language.trim() || !isObject(config) || !isObject(config.commands) || !isObject(config.replies)) {
      throw new Error(`Invalid shutdown language: ${language}`);
    }
    for (const action of actions) {
      const values = config.commands[action];
      if (!Array.isArray(values) || values.length === 0 ||
          values.some(value => typeof value !== "string" || !normalize(value))) {
        throw new Error(`${language}.commands.${action} must contain non-empty phrases`);
      }
    }
    const replies = {};
    for (const name of replyNames) {
      const reply = config.replies[name];
      if (typeof reply !== "string" || !reply.trim()) {
        throw new Error(`${language}.replies.${name} must contain text`);
      }
      replies[name] = reply.replace(/\{(request|confirm|cancel)\}/gu,
        (_, action) => config.commands[action][0]);
    }
    for (const action of actions) {
      for (const value of config.commands[action]) {
        const key = normalize(value);
        const previous = phrases.get(key);
        if (previous && (previous.language !== language || previous.action !== action)) {
          throw new Error(`Ambiguous shutdown phrase in ${language}.commands.${action}: ${value}`);
        }
        phrases.set(key, { language, action, replies });
      }
    }
  }
  return phrases;
}

function setActiveLanguages(languages) {
  activeLanguages = languages;
}

function getActiveLanguages() {
  if (activeLanguages === null) throw new Error("Local shutdown controls are not active");
  return activeLanguages;
}

module.exports = { loadLanguages, buildCommandMap, normalize, setActiveLanguages, getActiveLanguages };
