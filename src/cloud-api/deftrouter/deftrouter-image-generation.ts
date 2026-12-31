import axios from "axios";
import { randomUUID } from "crypto";
import { readFile, writeFile } from "fs/promises";
import path from "path";
import type { PluginContext } from "../../plugin/types";
import { LLMTool, ToolReturnTag } from "../../type";
import { decodeBase64, decodedExtension, NO_PILLOW } from "../../utils/generated-image";
import { getImageMimeType, getLatestGenImg, getLatestShowedImage, setLatestGenImg } from "../../utils/image";

interface GenerationResponse {
  data?: { b64_json?: string }[];
  error?: { message?: string };
}

export function createDeftrouterImageTool({ env, imageDir }: PluginContext): LLMTool {
  return {
    type: "function",
    function: {
      name: "generateImage",
      description: "Generate an image or edit the last displayed result",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Image description or edit instructions" },
          withImageContext: { type: "boolean", description: "Use the displayed generated image for an edit" },
        },
        required: ["prompt"],
      },
    },
    func: async ({ prompt, withImageContext }) => {
      if (!env.DEFTROUTER_API_KEY?.trim()) return `${ToolReturnTag.Error}Set DEFTROUTER_API_KEY to generate images.`;
      if (typeof prompt !== "string" || !prompt.trim()) return `${ToolReturnTag.Error}An image prompt is required.`;

      const body: { model: string; prompt: string; resolution: string; image_urls?: string[] } = {
        model: "seedream-5-5",
        prompt,
        resolution: "1K",
      };
      if (withImageContext) {
        if (env.DEFTROUTER_IMAGE_EDITS !== "true") {
          return `${ToolReturnTag.Error}Set DEFTROUTER_IMAGE_EDITS=true to allow sending a generated image for editing.`;
        }
        // A captured photo can also be the displayed image. Only reuse an explicitly shown result.
        const selected = getLatestShowedImage();
        if (!selected || selected !== getLatestGenImg() || !path.basename(selected).startsWith("deftrouter-image-")) {
          return `${ToolReturnTag.Error}Show the last generated Deftrouter image before asking to edit it.`;
        }
        try {
          body.image_urls = [`data:${getImageMimeType(selected)};base64,${await readFile(selected, "base64")}`];
        } catch {
          return `${ToolReturnTag.Error}Could not read the displayed image. No request was sent.`;
        }
      }

      try {
        const response = await axios.post<GenerationResponse>("https://api.deftrouter.com/v1/images/generations", body, {
          headers: { Authorization: `Bearer ${env.DEFTROUTER_API_KEY}`, "Idempotency-Key": randomUUID() },
          timeout: 600_000,
          maxRedirects: 0,
        });
        const encoded = response.data.data?.[0]?.b64_json;
        const bytes = typeof encoded === "string" && !response.data.error && decodeBase64(encoded);
        const extension = bytes && await decodedExtension(bytes);
        if (!bytes || !extension || extension === NO_PILLOW) {
          return `${ToolReturnTag.Error}Could not verify the image with Pillow. Check Deftrouter History before retrying.`;
        }
        const file = path.join(imageDir, `deftrouter-image-${randomUUID()}.${extension}`);
        await writeFile(file, bytes);
        setLatestGenImg(file);
        return `${ToolReturnTag.Success}Image file saved.`;
      } catch (error) {
        const status = axios.isAxiosError(error) && error.response?.status;
        return `${ToolReturnTag.Error}Image generation failed${status ? ` (HTTP ${status})` : ""}. Check Deftrouter History before retrying.`;
      }
    },
  };
}
