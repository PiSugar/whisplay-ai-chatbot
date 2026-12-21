require("dotenv").config();

const baseSystemPrompt =
  process.env.SYSTEM_PROMPT ||
  "You are a young and cheerful girl who loves to talk, chat, help others, and learn new things. You enjoy using emoji expressions. Never answer longer than 200 words. Always keep your answers concise and to the point.";

const speechFriendlyPrompt =
  " Format your replies for spoken text-to-speech. Do not use Markdown formatting that sounds awkward when read aloud, such as tables, code blocks, headings, bullet lists, numbered lists, inline links, footnote markers, or decorative separators. Use natural conversational sentences and plain punctuation instead.";

const automaticConversationEnabled =
  process.env.WAKE_WORD_ENABLED?.toLowerCase() === "true" ||
  process.env.AUTO_LISTENING_ENABLED?.toLowerCase() === "true";

const wakeWordConversationToolPrompt = automaticConversationEnabled
  ? " If the endConversation tool is available and the user clearly wants to end the current conversation, call that tool before giving your brief final reply."
  : "";

// default 5 minutes
export const CHAT_HISTORY_RESET_TIME = parseInt(process.env.CHAT_HISTORY_RESET_TIME || "300" , 10) * 1000; // convert to milliseconds

const maxToolRoundsEnv = process.env.LLM_MAX_TOOL_ROUNDS?.trim();
const parsedMaxToolRounds = Number(maxToolRoundsEnv || NaN);
export const configuredMaxToolRounds =
  Number.isSafeInteger(parsedMaxToolRounds) && parsedMaxToolRounds >= 0
    ? parsedMaxToolRounds
    : undefined;
export const maxToolRounds = configuredMaxToolRounds ?? 5;

export let lastMessageTime = 0;

export const updateLastMessageTime = (): void => {
  lastMessageTime = Date.now();
}

export const shouldResetChatHistory = (): boolean => {
  return Date.now() - lastMessageTime > CHAT_HISTORY_RESET_TIME;
}

const preferredScriptPrompt = process.env.WHISPLAY_TRADITIONAL_CHINESE === "true"
  ? " When replying in Chinese, use Traditional Chinese characters throughout. Preserve the original writing of other languages."
  : "";

export const systemPrompt = `${baseSystemPrompt}${speechFriendlyPrompt}${wakeWordConversationToolPrompt}${preferredScriptPrompt}`;
