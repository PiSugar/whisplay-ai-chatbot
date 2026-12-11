import { pluginRegistry } from "../registry";
import { VisionPlugin } from "../types";
import { LLMTool } from "../../type";

export function registerVisionPlugins(): void {
  pluginRegistry.register({
    name: "ollama",
    displayName: "Ollama Vision",
    version: "1.0.0",
    type: "vision",
    description: "Ollama local vision model",
    activate: () => {
      const { addOllamaVisionTool } = require("../../cloud-api/local/ollama-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addOllamaVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "openai",
    displayName: "OpenAI Vision",
    version: "1.0.0",
    type: "vision",
    description: "OpenAI vision model",
    activate: () => {
      const { addOpenaiVisionTool } = require("../../cloud-api/openai/openai-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addOpenaiVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "deepseek",
    displayName: "DeepSeek Vision",
    version: "1.0.0",
    type: "vision",
    description: "DeepSeek multimodal image understanding",
    activate: () => {
      const { addDeepseekVisionTool } = require("../../cloud-api/deepseek/deepseek-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addDeepseekVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "gemini",
    displayName: "Gemini Vision",
    version: "1.0.0",
    type: "vision",
    description: "Google Gemini vision model",
    activate: () => {
      const { addGeminiVisionTool } = require("../../cloud-api/gemini/gemini-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addGeminiVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "volcengine",
    displayName: "Volcengine Vision",
    version: "1.0.0",
    type: "vision",
    description: "Volcengine vision model",
    activate: () => {
      const { addVolcengineVisionTool } = require("../../cloud-api/volcengine/volcengine-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addVolcengineVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "aws",
    displayName: "Amazon Bedrock Vision",
    version: "1.0.0",
    type: "vision",
    description: "Amazon Bedrock vision model",
    activate: () => {
      const { addAwsVisionTool } = require("../../cloud-api/aws/aws-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addAwsVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "atlascloud",
    displayName: "Atlas Cloud Vision",
    version: "1.0.0",
    type: "vision",
    description: "Atlas Cloud vision model",
    activate: () => {
      const { addAtlascloudVisionTool } = require("../../cloud-api/atlascloud/atlascloud-vision");
      return {
        addVisionTools: (tools: LLMTool[]) => addAtlascloudVisionTool(tools),
      };
    },
  } as VisionPlugin);

  pluginRegistry.register({
    name: "eai182x",
    displayName: "EAI182X-M2",
    version: "1.0.0",
    type: "vision",
    description: "Offline photo understanding through RKLLM3 Server",
    activate: (ctx) => {
      const { createEai182xClient, EAI182X_DEFAULT_MODEL } = require("../../cloud-api/local/eai182x");
      const { addOpenaiVisionTool } = require("../../cloud-api/openai/openai-vision");
      const { env } = ctx;
      const client = createEai182xClient(env);
      const model = env.EAI182X_VISION_MODEL || env.EAI182X_LLM_MODEL || EAI182X_DEFAULT_MODEL;
      return {
        addVisionTools: (tools: LLMTool[]) => addOpenaiVisionTool(tools, client, model),
      };
    },
  } as VisionPlugin);
}
