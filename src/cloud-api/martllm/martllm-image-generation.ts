import axios from "axios";
import { randomUUID } from "crypto";
import { writeFile } from "fs/promises";
import path from "path";
import type { PluginContext } from "../../plugin/types";
import { LLMTool, ToolReturnTag } from "../../type";
import { setLatestGenImg } from "../../utils/image";

const API_URL = "https://api.martllm.com/v1/images/generations";
const ARTIFACT_ORIGIN = "https://api.martllm.com/";

interface GenerationResponse {
  data?: { b64_json?: string; url?: string }[];
  error?: { message?: string; code?: string };
}

// MartLLM models answer PNG, JPEG or WebP, so the file takes the extension its bytes show.
function extensionOf(bytes: Buffer): string {
  if (bytes[0] === 0x89 && bytes.toString("latin1", 1, 4) === "PNG") return "png";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp";
  return "jpg";
}

export function createMartLLMImageTool({ env, imageDir }: PluginContext): LLMTool {
  return {
    type: "function",
    function: {
      name: "generateImage",
      description: "Generate an image from a text prompt",
      parameters: {
        type: "object",
        properties: { prompt: { type: "string", description: "Image description" } },
        required: ["prompt"],
      },
    },
    func: async ({ prompt, withImageContext }) => {
      if (withImageContext) return `${ToolReturnTag.Error}MartLLM image generation takes a text-only prompt.`;
      if (!env.MARTLLM_API_KEY) return `${ToolReturnTag.Error}Set MARTLLM_API_KEY to generate images.`;
      const headers = { Authorization: `Bearer ${env.MARTLLM_API_KEY}` };
      try {
        const response = await axios.post<GenerationResponse>(
          API_URL,
          {
            model: env.MARTLLM_IMAGE_MODEL || "google/nano-banana-3",
            prompt,
            n: 1,
            response_format: "b64_json",
          },
          { headers, timeout: 600_000, maxRedirects: 0 },
        );
        const item = response.data.data?.[0];
        let bytes: Buffer | null = item?.b64_json ? Buffer.from(item.b64_json, "base64") : null;
        // A picture the model only sent as a link comes back as a MartLLM file link; it needs the same key.
        if (!bytes && item?.url?.startsWith(ARTIFACT_ORIGIN)) {
          const file = await axios.get<ArrayBuffer>(item.url, {
            headers,
            responseType: "arraybuffer",
            timeout: 120_000,
            maxRedirects: 0,
          });
          bytes = Buffer.from(file.data);
        }
        if (!bytes?.length) return `${ToolReturnTag.Error}No image was generated.`;
        const file = path.join(imageDir, `martllm-image-${randomUUID()}.${extensionOf(bytes)}`);
        await writeFile(file, bytes);
        setLatestGenImg(file);
        return `${ToolReturnTag.Success}Image file saved.`;
      } catch (error) {
        if (axios.isAxiosError<GenerationResponse>(error) && error.response) {
          const detail = error.response.data?.error?.message || `HTTP ${error.response.status}`;
          return `${ToolReturnTag.Error}Image generation failed: ${detail}`;
        }
        return `${ToolReturnTag.Error}Image generation failed.`;
      }
    },
  };
}
