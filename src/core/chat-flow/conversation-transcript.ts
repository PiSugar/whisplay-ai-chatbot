import type { ConversationList, ConversationMessage } from "../../type/conversation";

const MAX_TITLE_LENGTH = 36;

export class ConversationTranscript {
  private messages = new Map<string, Map<string, ConversationMessage>>();
  private titles = new Map<string, string>();

  list(id: string): ConversationMessage[] {
    return Array.from(this.messages.get(id)?.values() ?? []);
  }

  withTitles(conversations: ConversationList): ConversationList {
    return {
      ...conversations,
      entries: conversations.entries.map(entry => ({
        ...entry,
        title: this.titles.get(entry.id) ?? entry.title,
      })),
    };
  }

  add(id: string, message: ConversationMessage): { changed: boolean; titled?: boolean } {
    if (!message.text.trim() && !message.tool_display) return { changed: false };
    let messages = this.messages.get(id);
    if (!messages) {
      messages = new Map();
      this.messages.set(id, messages);
    }
    const previous = messages.get(message.key);
    if (previous?.text === message.text &&
        JSON.stringify(previous.tool_display) === JSON.stringify(message.tool_display)) {
      return { changed: false };
    }
    messages.set(message.key, message);
    if (message.role !== "user" || this.titles.has(id)) return { changed: true };

    const text = Array.from(message.text.trim().replace(/\s+/g, " "));
    const title = text.length > MAX_TITLE_LENGTH
      ? text.slice(0, MAX_TITLE_LENGTH - 1).join("").trimEnd() + "…"
      : text.join("");
    this.titles.set(id, title);
    return { changed: true, titled: true };
  }
}
