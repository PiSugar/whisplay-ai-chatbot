const path = require("node:path");
const { createPowerController } = require("./power");
const { loadLanguages, setActiveLanguages } = require("./language-config");

module.exports = {
  name: "device-openai",
  displayName: "OpenAI with local device commands",
  version: "1.1.0",
  type: "llm",
  activate() {
    const original = require(path.join(__dirname, "../../dist/cloud-api/openai/openai-llm.js")).default;
    let power = null;
    setActiveLanguages(null);
    try {
      const languages = loadLanguages();
      power = createPowerController({ languages });
      setActiveLanguages(languages);
      console.log("[DeviceControl] Active shutdown languages:", Object.keys(languages).join(", "));
    } catch (error) {
      console.error("[DeviceControl] Voice shutdown disabled: invalid language configuration:", error.message);
    }
    return {
      ...original,
      async chatWithLLMStream(messages, partial, end, thinking, invoke) {
        // Only a new direct user message can enter the local command handler.
        // Model-generated function arguments and tool results never reach it.
        const directUserMessages = messages.filter(message => message.role === "user");
        const directTurn = directUserMessages.length === 1 && messages.every(message =>
          message.role === "user" || message.role === "system");
        if (power && directTurn) {
          const reply = power.handle(directUserMessages[0].content);
          if (reply !== null) {
            partial(reply);
            end();
            return;
          }
        }
        return original.chatWithLLMStream(messages, partial, end, thinking, invoke);
      },
      resetChatHistory() {
        power?.reset();
        return original.resetChatHistory();
      },
    };
  },
};
