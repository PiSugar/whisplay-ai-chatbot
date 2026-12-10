import dotenv from "dotenv";
import { OpenAI } from "openai";
import { LLMTool } from "../../type";
import { proxyFetch } from "../proxy-fetch";
import { addOpenaiVisionTool } from "../openai/openai-vision";

dotenv.config();

const atlascloudApiKey = process.env.ATLASCLOUD_API_KEY || "";
export const atlascloudVisionModel =
  process.env.ATLASCLOUD_VISION_MODEL || "google/gemini-3.1-flash-lite";

const atlascloud = atlascloudApiKey
  ? new OpenAI({
      apiKey: atlascloudApiKey,
      baseURL: "https://api.atlascloud.ai/v1",
      fetch: proxyFetch as any,
    })
  : null;

// Atlas Cloud is OpenAI-compatible, so reuse the chat-completions vision tool.
export const addAtlascloudVisionTool = (visionTools: LLMTool[]): void => {
  if (!atlascloud) return;
  addOpenaiVisionTool(visionTools, atlascloud, atlascloudVisionModel);
};
