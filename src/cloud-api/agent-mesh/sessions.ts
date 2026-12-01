import type { LLMProvider } from "../../plugin/types";

const MAX_CONVERSATIONS = 12;

export function createSessionProvider(makeProvider: (id: string) => LLMProvider): LLMProvider {
  const sessions = new Map<string, { provider: LLMProvider; createdAt: number }>();
  const addSession = (id: string) => {
    sessions.set(id, { provider: makeProvider(id), createdAt: Date.now() });
  };
  let activeId = "1";
  addSession(activeId);

  const active = () => sessions.get(activeId)!.provider;

  return {
    chatWithLLMStream: (...args) => active().chatWithLLMStream(...args),
    resetChatHistory: () => active().resetChatHistory(),
    summaryTextWithLLM: (text, prefix) => active().summaryTextWithLLM?.(text, prefix) ?? Promise.resolve(text),
    conversations: {
      list: () => ({
        activeId,
        entries: Array.from(sessions, ([id, { createdAt }]) => ({ id, title: `Conversation ${id}`, createdAt })),
        canCreate: sessions.size < MAX_CONVERSATIONS,
      }),
      change: ({ action, id }) => {
        if (action === "create") {
          if (sessions.size >= MAX_CONVERSATIONS) throw new Error("Conversation limit reached.");
          const nextId = String(sessions.size + 1);
          addSession(nextId);
          activeId = nextId;
        } else {
          if (!id || !sessions.has(id)) throw new Error("Conversation not found.");
          activeId = id;
        }
      },
    },
  };
}
