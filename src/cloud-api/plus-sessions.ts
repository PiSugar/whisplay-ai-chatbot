import type { LLMProvider } from "../plugin/types";
import type { Message } from "../type";
import { createSessionProvider } from "./agent-mesh/sessions";
import { chatTurn } from "./chat-turn";

/** Restore the dialogue when a provider has one mutable history for the process. */
export function createPlusSessionProvider(provider: LLMProvider): LLMProvider {
  let loadedId: string | undefined;
  let queue = Promise.resolve();
  return createSessionProvider(id => {
    const history: Message[] = [];
    return {
      resetChatHistory: () => {
        history.length = 0;
        if (loadedId === id) loadedId = undefined;
      },
      summaryTextWithLLM: provider.summaryTextWithLLM,
      chatWithLLMStream: (input, partial, end, thinking, invoke, toolCallRounds) => {
        const signal = chatTurn.getStore();
        const task = queue.then(async () => {
          if (signal?.aborted) return;
          const restore = loadedId !== id;
          loadedId = undefined;
          if (restore) {
            if (provider.resetSessionHistory) await provider.resetSessionHistory();
            else await provider.resetChatHistory();
          }
          if (signal?.aborted) return;
          let reply = "";
          let ended = false;
          const prompt = restore ? [...history.map(message => ({ ...message })), ...input] : input;
          await provider.chatWithLLMStream(prompt, value => {
            if (signal?.aborted || ended) return;
            reply += value;
            partial(value);
          }, () => { ended = true; }, thinking, invoke, toolCallRounds);
          if (signal?.aborted) return;
          if (ended && reply.trim()) {
            history.push(...input.map(message => ({ ...message })), { role: "assistant", content: reply });
            loadedId = id;
          }
          end();
        });
        queue = task.catch(() => {});
        return task;
      },
    };
  });
}
