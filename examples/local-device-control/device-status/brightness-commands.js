const { normalize } = require("../device-openai/language-config");

const zhDigits = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function parsePercent(value) {
  if (/^\d+$/u.test(value)) return Number(value);
  if (value === "一百" || value === "百") return 100;
  const parts = value.split("十");
  if (parts.length === 2) {
    const tens = parts[0] === "" ? 1 : zhDigits[parts[0]];
    const ones = parts[1] === "" ? 0 : zhDigits[parts[1]];
    return tens * 10 + ones;
  }
  return zhDigits[value] ?? NaN;
}

const relative = [
  { language: "zh", delta: 10, phrases: ["亮一點", "亮一点", "調亮一點", "调亮一点", "螢幕亮一點", "屏幕亮一点"] },
  { language: "zh", delta: -10, phrases: ["暗一點", "暗一点", "調暗一點", "调暗一点", "螢幕暗一點", "屏幕暗一点"] },
  { language: "en", delta: 10, phrases: ["brighter", "make it brighter", "turn up the brightness"] },
  { language: "en", delta: -10, phrases: ["dimmer", "make it dimmer", "turn down the brightness"] },
  { language: "ja", delta: 10, phrases: ["明るくして", "少し明るくして"] },
  { language: "ja", delta: -10, phrases: ["暗くして", "少し暗くして"] },
];

function reply(language, percent) {
  if (language === "zh") return `對話亮度已調整為百分之${percent}。`;
  if (language === "ja") return `会話中の明るさを${percent}パーセントにしました。`;
  return `Conversation brightness set to ${percent} percent.`;
}

function matchBrightnessCommand(text, settings) {
  if (typeof text !== "string" || !settings) return null;
  const value = normalize(text);
  for (const item of relative) {
    if (item.phrases.includes(value)) {
      return { reply: reply(item.language, settings.adjustConversationBrightness(item.delta)) };
    }
  }
  const patterns = [
    ["zh", /^(?:請|请)?(?:把)?(?:螢幕|屏幕|畫面|画面)?(?:的)?亮度(?:調整?到|調成|調到|調為|调到|调成|调为|設定為|设置为|[調调])?(?:百分之)?([\d〇零一二兩两三四五六七八九十百]+)%?$/u],
    ["en", /^(?:please )?(?:set |change )?(?:the )?(?:screen )?brightness(?: to| at)? (\d{1,3})(?:\s*%| percent)?$/u],
    ["ja", /^(?:画面の)?明るさ(?:を)?(\d{1,3})(?:%|パーセント)(?:にして|にしてください)?$/u],
  ];
  for (const [language, pattern] of patterns) {
    const match = value.match(pattern);
    if (match) {
      const percent = parsePercent(match[1]);
      if (Number.isInteger(percent) && percent >= 1 && percent <= 100) {
        return { reply: reply(language, settings.setConversationBrightness(percent)) };
      }
    }
  }
  return null;
}

module.exports = { matchBrightnessCommand, parsePercent };
