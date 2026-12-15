import { readFileSync } from "fs";
import type { Message } from "../type";
import { consumePendingCapturedImgForChat, getImageMimeType } from "../utils/image";

export interface TurnPhoto {
  message: Message;
  url: string;
}

export function captureTurnPhoto(input: Message[]): TurnPhoto | undefined {
  const message = [...input].reverse().find(item => item.role === "user");
  if (!message) return;
  const path = consumePendingCapturedImgForChat();
  if (!path) return;
  const bytes = readFileSync(path).toString("base64");
  return { message, url: `data:${getImageMimeType(path)};base64,${bytes}` };
}

export function messagesWithTurnPhoto(history: Message[], photo?: TurnPhoto) {
  const messages = [...history];
  // Context compaction can remove the photo question during a long tool exchange.
  if (photo && !messages.includes(photo.message)) {
    const firstDialogue = messages.findIndex(message => message.role !== "system");
    messages.splice(firstDialogue < 0 ? messages.length : firstDialogue, 0, photo.message);
  }
  return messages.map(msg => ({
    role: msg.role,
    content: photo && msg === photo.message ? [
      { type: "text", text: msg.content || "" },
      { type: "image_url", image_url: { url: photo.url } },
    ] : msg.content,
    ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
    ...(msg.reasoning_details ? { reasoning_details: msg.reasoning_details } : {}),
    ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
  }));
}
