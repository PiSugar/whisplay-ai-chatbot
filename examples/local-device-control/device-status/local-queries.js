const { normalize, buildCommandMap } = require("../device-openai/language-config");

function createLocalQueryMatcher(languages, { readWifi, readDevice }) {
  const shutdown = buildCommandMap(languages);
  const aliases = new Map();
  for (const [language, pack] of Object.entries(languages)) {
    if (!pack.queries) continue;
    for (const [kind, config] of Object.entries(pack.queries)) {
      if (!["wifi", "device"].includes(kind) || !Array.isArray(config.phrases) ||
          config.phrases.length === 0 || config.phrases.some(phrase => typeof phrase !== "string" || !normalize(phrase)) ||
          ["reply", "unavailable", "unknown", ...(kind === "wifi" ? ["disconnected"] : [])]
            .some(key => typeof config[key] !== "string" || !config[key].trim())) {
        throw new Error(`Invalid local ${language}.${kind} query`);
      }
      for (const phrase of config.phrases) {
        const key = normalize(phrase);
        const previous = aliases.get(key);
        if (shutdown.has(key) || (previous && (previous.language !== language || previous.kind !== kind))) {
          throw new Error(`Ambiguous local command: ${phrase}`);
        }
        aliases.set(key, { kind, language, config });
      }
    }
  }

  function render(template, values, unknown) {
    return template.replace(/\{(ssid|signal|battery|temperature|uptime)\}/gu,
      (_, key) => values[key] ?? unknown);
  }

  return text => {
    if (typeof text !== "string") return null;
    const query = aliases.get(normalize(text));
    if (!query) return null;
    const { kind, config } = query;
    return { reply: (async () => {
      try {
        if (kind === "wifi") {
          const wifi = await readWifi();
          if (!wifi.connected) return config.disconnected;
          return render(config.reply, { ssid: wifi.ssid, signal: wifi.signalPercent }, config.unknown);
        }
        const device = await readDevice();
        return render(config.reply, { battery: device.batteryPercent, temperature: device.cpuTemperatureC,
          uptime: device.uptimeMinutes }, config.unknown);
      } catch {
        return config.unavailable;
      }
    })() };
  };
}

module.exports = { createLocalQueryMatcher };
