import { OpenAI } from "openai";
import type { LLMProvider } from "../../plugin/types";
import { fetchModelCatalog } from "../model-catalog";
import { createOpenaiChatProvider } from "../openai/openai-llm";
import { proxyFetch } from "../proxy-fetch";

const baseURL = "https://llm.onerouter.pro/v1";
const apiKey = process.env.INFRON_API_KEY?.trim();
const model = process.env.INFRON_LLM_MODEL?.trim() || "openai/gpt-4o-mini";

const provider: LLMProvider = apiKey
  ? createOpenaiChatProvider({
      provider: "infron",
      client: new OpenAI({ apiKey, baseURL, organization: null, project: null, fetch: proxyFetch as any }),
      model,
      includeTools: process.env.INFRON_ENABLE_TOOLS?.toLowerCase() !== "false",
      stream: process.env.INFRON_USE_STREAM?.toLowerCase() !== "false",
      maxMessages: parseInt(process.env.INFRON_MAX_MESSAGES_LENGTH || "0", 10),
      rememberImages: "turn",
      attachImages: process.env.USE_CAPTURED_IMAGE_IN_CHAT?.toLowerCase() === "true",
      contextWindowResolver: async () => {
        const catalog = await fetchModelCatalog(`${baseURL}/models`);
        const match = catalog.find(entry => entry.id === model);
        return match?.context_length ? Number(match.context_length) : undefined;
      },
    })
  : {
      chatWithLLMStream: async (_messages, partial, end) => {
        partial("Set INFRON_API_KEY in .env and restart Whisplay.");
        end();
      },
      resetChatHistory: () => {},
      summaryTextWithLLM: async text => text,
    };

export default provider;
