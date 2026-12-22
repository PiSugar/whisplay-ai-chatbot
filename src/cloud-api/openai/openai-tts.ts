import getAudioDurationInSeconds from "get-audio-duration";
import { openai } from "./openai"; // Assuming openai is exported from openai.ts
import { openaiSpeechConfig } from "./models";
import { realtimeSpeech } from "./realtime-speech";
import dotenv from "dotenv";
import { TTSResult } from "../../type";

dotenv.config();

const { model, voice, realtime } = openaiSpeechConfig();

const openaiTTS = async (
  text: string
): Promise<TTSResult> => {
  if (!openai) {
    console.error("OpenAI API key is not set.");
    return { duration: 0 };
  }
  if (realtime) {
    try {
      return await realtimeSpeech(openai, model, voice, text);
    } catch (error) {
      console.error("OpenAI Realtime TTS failed:", error);
      return { duration: 0 };
    }
  }
  const mp3 = await openai.audio.speech.create({
    model,
    voice,
    input: text,
  }).catch((error) => {
    console.log("OpenAI TTS failed:", error);
    return null;
  });
  if (!mp3) {
    return { duration: 0 };
  }
  const buffer = Buffer.from(await mp3.arrayBuffer());
  const duration = await getAudioDurationInSeconds(new Uint8Array(buffer));
  return { buffer, duration: duration * 1000 };
};

export default openaiTTS;
