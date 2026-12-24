export const defaultOpenaiLLMModel = "gpt-6-luna";

export function openaiSpeechConfig() {
  const model = process.env.OPENAI_VOICE_MODEL || "gpt-realtime-2.1-mini";
  const realtime = model.startsWith("gpt-realtime");
  const voice = process.env.OPENAI_VOICE_TYPE || (realtime ? "marin" : "nova");
  return { model, realtime, voice };
}

// Luna requires reasoning off for Chat Completions tools. The pinned SDK
// predates "none" in its reasoning_effort union.
export function chatToolOptions(model: string): Record<string, string> {
  return model === "gpt-6-luna" ? { reasoning_effort: "none" } : {};
}
