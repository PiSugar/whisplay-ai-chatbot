import fs from "fs";
import dotenv from "dotenv";
import { openai } from "./openai"; // Assuming openai is exported from openai.ts

dotenv.config();

const OpenAiAsrModel = process.env.OPENAI_ASR_MODEL || "whisper-1"; //default to whisper-1 - changeable if openai compatible provider like NanoGPT is used

const traditionalChinese = process.env.WHISPLAY_TRADITIONAL_CHINESE === "true";
const OpenAiAsrPrompt = process.env.OPENAI_ASR_PROMPT?.trim() ||
  (traditionalChinese ? "Transcribe the original language without translation. Use Traditional Chinese for Chinese speech, normal Japanese writing for Japanese speech, and English for English speech." : "");

type DetectedLanguage = { code?: string };

let chineseConverter: ((value: string) => string) | undefined;

export function toTraditionalChineseTranscript(text: string, languages: DetectedLanguage[] = []): string {
  const codes = languages.map(language => language.code?.toLowerCase() || "");
  const hasChinese = codes.some(code => /^(zh|cmn|yue)(?:[-_]|$)/.test(code));
  const hasJapanese = codes.some(code => /^(ja|jpn)(?:[-_]|$)/.test(code));
  const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  // A compatibility fallback for older transcription APIs without language metadata.
  const unmistakablySimplifiedChinese = /[请现这们说吗么过还让给网语调发觉务电间认]/u.test(text);
  if (hasJapanese || hasKana || !(hasChinese || (!codes.length && unmistakablySimplifiedChinese))) {
    return text;
  }
  if (!chineseConverter) {
    const opencc = require("opencc-js");
    chineseConverter = opencc.Converter({ from: "cn", to: "tw" });
  }
  return chineseConverter!(text);
}

export const recognizeAudio = async (
  audioFilePath: string
): Promise<string> => {
  if (!openai) {
    console.error("OpenAI API key is not set.");
    return "";
  }
  if (!fs.existsSync(audioFilePath)) {
    console.error("Audio file does not exist:", audioFilePath);
    return "";
  }

  try {
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(audioFilePath),
      model: OpenAiAsrModel,
      ...(OpenAiAsrPrompt ? { prompt: OpenAiAsrPrompt } : {}),
    });
    const languages = (transcription as typeof transcription & { languages?: DetectedLanguage[] }).languages || [];
    let text = transcription.text;
    if (traditionalChinese) {
      try {
        text = toTraditionalChineseTranscript(text, languages);
      } catch (error) {
        console.warn("Traditional Chinese conversion failed:", error);
      }
    }
    console.log("Transcription result:", text);
    return text;
  } catch (error) {
    console.error("Audio recognition failed:", error);
    return "";
  }
};
