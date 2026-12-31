import dotenv from "dotenv";
import { OpenAI } from "openai";
import { proxyFetch } from "../proxy-fetch";

dotenv.config();

export const aiapiNetworkApiKey = process.env.AIAPI_NETWORK_API_KEY || "";
export const aiapiNetworkBaseUrl = "https://api.aiapi.network/v1";

// The SDK adds OPENAI_ORG_ID, OPENAI_PROJECT_ID and OPENAI_CUSTOM_HEADERS to
// every client. Those belong to OpenAI, so only these headers are sent.
const headers = {
  Accept: "application/json",
  Authorization: `Bearer ${aiapiNetworkApiKey}`,
  "Content-Type": "application/json",
};

export const aiapiNetwork = aiapiNetworkApiKey
  ? new OpenAI({
      apiKey: aiapiNetworkApiKey,
      baseURL: aiapiNetworkBaseUrl,
      fetch: (url, options) => proxyFetch(url, { ...options, headers }),
    })
  : null;
