import { pluginRegistry } from "../registry";
import { ImageGenerationPlugin } from "../types";
import { LLMTool } from "../../type";

export function registerImageGenerationPlugins(): void {
  pluginRegistry.register({
    name: "gemini",
    displayName: "Gemini Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "Google Gemini image generation",
    activate: () => {
      const { addGeminiGenerationTool } = require("../../cloud-api/gemini/gemini-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) =>
          addGeminiGenerationTool(tools),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "openai",
    displayName: "OpenAI Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "OpenAI DALL-E image generation",
    activate: () => {
      const { addOpenaiGenerationTool } = require("../../cloud-api/openai/openai-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) =>
          addOpenaiGenerationTool(tools),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "volcengine",
    displayName: "Volcengine Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "Volcengine image generation",
    activate: () => {
      const { addVolcengineGenerationTool } = require("../../cloud-api/volcengine/volcengine-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) =>
          addVolcengineGenerationTool(tools),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "llm8850lcm",
    displayName: "LLM8850 LCM Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "LLM8850 LCM local image generation via HTTP API",
    activate: () => {
      const { addLlm8850lcmGenerationTool } = require("../../cloud-api/local/llm8850lcm-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) =>
          addLlm8850lcmGenerationTool(tools),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "aws",
    displayName: "Amazon Bedrock Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "Amazon Bedrock image generation",
    activate: () => {
      const { addAwsGenerationTool } = require("../../cloud-api/aws/aws-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) =>
          addAwsGenerationTool(tools),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "minimax",
    displayName: "MiniMax H3 Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "Generate images from text prompts with MiniMax H3",
    activate: (ctx) => {
      const { createMiniMaxImageTool } = require("../../cloud-api/minimax/minimax-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) => tools.push(createMiniMaxImageTool(ctx)),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "martllm",
    displayName: "MartLLM Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "Generate images from text prompts with MartLLM",
    activate: (ctx) => {
      const { createMartLLMImageTool } = require("../../cloud-api/martllm/martllm-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) => tools.push(createMartLLMImageTool(ctx)),
      };
    },
  } as ImageGenerationPlugin);

  pluginRegistry.register({
    name: "deftrouter",
    displayName: "Deftrouter Image Generation",
    version: "1.0.0",
    type: "image-generation",
    description: "Generate images with Seedream 5.5 and optionally edit the last displayed result",
    activate: (ctx) => {
      const { createDeftrouterImageTool } = require("../../cloud-api/deftrouter/deftrouter-image-generation");
      return {
        addImageGenerationTools: (tools: LLMTool[]) => tools.push(createDeftrouterImageTool(ctx)),
      };
    },
  } as ImageGenerationPlugin);
}
