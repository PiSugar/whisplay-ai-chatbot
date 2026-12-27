import axios from "axios";
import { spawn } from "child_process";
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

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// The screen opens generated pictures with Pillow (python/chatbot-ui.py; install_dependencies.sh installs
// python3-pillow), so a picture is saved only after Pillow has checked its structure (verify: chunks and
// checksums) and decoded all of it (load), since load alone accepts a cut PNG whose pixels are all there.
// Exit 3 = no Pillow.
const PILLOW_CHECK = `import io, sys
try:
    from PIL import Image
except ImportError:
    sys.exit(3)
data = sys.stdin.buffer.read()
Image.open(io.BytesIO(data)).verify()
image = Image.open(io.BytesIO(data))
image.load()
print(image.format)`;
const EXTENSIONS: Record<string, string> = { PNG: "png", JPEG: "jpg", MPO: "jpg", WEBP: "webp" };
const NO_PILLOW = "no-pillow";

// The extension for a PNG, JPEG or WebP that decodes in full; null for anything else (an HTML page, cut or
// garbled data, marker-only files); NO_PILLOW when python3 or Pillow is missing, so nothing can be checked.
function decodedExtension(bytes: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn("python3", ["-c", PILLOW_CHECK], { stdio: ["pipe", "pipe", "ignore"], timeout: 30_000 });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => resolve(NO_PILLOW));
    child.on("close", (code) => resolve(code === 3 ? NO_PILLOW : code === 0 ? EXTENSIONS[out.trim()] ?? null : null));
    child.stdin.on("error", () => {}); // Python may exit before reading everything
    child.stdin.end(bytes);
  });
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
        const extension = await decodedExtension(bytes);
        if (extension === NO_PILLOW)
          return `${ToolReturnTag.Error}Image generation failed: python3 with Pillow is needed to check the image (sudo apt install python3-pillow).`;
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
