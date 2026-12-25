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

const PNG_START = Buffer.from("89504e470d0a1a0a", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex"); // the IEND chunk every whole PNG ends with
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// MartLLM models answer PNG, JPEG or WebP. Only a whole file of one of those is saved, under the extension
// its bytes show; anything else (an HTML error page, cut or garbled data) is null and is never saved.
function imageExtension(bytes: Buffer): string | null {
  const n = bytes.length;
  if (n >= 20 && bytes.subarray(0, 8).equals(PNG_START) && bytes.subarray(n - 12).equals(PNG_END)) return "png";
  // ponytail: a JPEG must end on its EOI marker; one with padding after EOI is refused (none seen from MartLLM).
  if (n >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes[n - 2] === 0xff && bytes[n - 1] === 0xd9)
    return "jpg";
  if (n >= 16 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP" && bytes.readUInt32LE(4) + 8 === n)
    return "webp";
  return null;
}

// Buffer.from(…, "base64") skips characters it can't read, so the text is checked before it is decoded.
function decodeBase64(text: string): Buffer | null {
  const clean = text.replace(/\s+/g, "");
  return clean.length % 4 === 0 && BASE64.test(clean) ? Buffer.from(clean, "base64") : null;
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
        let bytes: Buffer | null = null;
        if (item?.b64_json) {
          bytes = decodeBase64(item.b64_json);
          if (!bytes) return `${ToolReturnTag.Error}Image generation failed: the image data was not valid base64.`;
        } else if (item?.url?.startsWith(ARTIFACT_ORIGIN)) {
          // A picture the model only sent as a link comes back as a MartLLM file link; it needs the same key.
          const file = await axios.get<ArrayBuffer>(item.url, {
            headers,
            responseType: "arraybuffer",
            timeout: 120_000,
            maxRedirects: 0,
          });
          bytes = Buffer.from(file.data);
        }
        if (!bytes?.length) return `${ToolReturnTag.Error}No image was generated.`;
        const extension = imageExtension(bytes);
        if (!extension) return `${ToolReturnTag.Error}Image generation failed: the file was not a whole PNG, JPEG or WebP image.`;
        const file = path.join(imageDir, `martllm-image-${randomUUID()}.${extension}`);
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
