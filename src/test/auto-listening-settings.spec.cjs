const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

test("configure groups Agent Mesh, Zipformer, and Auto Listening settings", () => {
  const file = path.join(__dirname, "../../dist/configure-env.js");
  const source = fs.readFileSync(file, "utf8");
  const groups = vm.runInNewContext(
    source.slice(0, source.lastIndexOf("\nmain()")) + "\nbuildGroupedSections(parseTemplate())",
    {
      __dirname: path.dirname(file), exports: {},
      require: id => id === "readline/promises" ? { createInterface() {} } : require(id),
    },
  );
  const sectionEntries = (groupKey, title) => {
    const group = groups.find(entry => entry.group.key === groupKey);
    return group.sections.find(section => section.title === title).entries;
  };
  const keys = (groupKey, title) => Array.from(sectionEntries(groupKey, title), entry => entry.key);
  assert.deepEqual(keys("providers-local", "Zipformer ASR"), [
    "ZIPFORMER_MODEL_DIR", "ZIPFORMER_PYTHON_PATH", "ZIPFORMER_THREADS",
  ]);
  assert.deepEqual(keys("ai-features", "Auto Listening").slice(0, 2), [
    "AUTO_LISTENING_ENABLED", "AUTO_LISTENING_END_KEYWORDS",
  ]);
  const endKeywords = sectionEntries("ai-features", "Auto Listening")[1];
  assert.equal(endKeywords.commented, false);
  assert.equal(endKeywords.defaultValue, "byebye,goodbye,bye for now,stop,all done,end conversation");
  assert.ok(!keys("ai-features", "Auto Listening").includes("WAKE_WORD_END_KEYWORDS"));
  assert.ok(keys("ai-features", "Wake word").includes("WAKE_WORD_END_KEYWORDS"));
  const core = sectionEntries("core", "Core");
  assert.ok(core.find(entry => entry.key === "ASR_SERVER").options.includes("zipformer"));
  assert.ok(!groups.some(entry => entry.group.title === "Agent Mesh"));
  assert.deepEqual(keys("integration-network", "Agent Mesh"), [
    "AGENT_MESH_NODE_URL", "AGENT_MESH_TOKEN_PATH", "AGENT_MESH_TOKEN", "AGENT_MESH_TIMEOUT_MS",
    "AGENT_MESH_MCP_ENABLED", "AGENT_MESH_MCP_PEER_ID", "AGENT_MESH_MCP_SERVICE", "AGENT_MESH_MCP_TOOLS",
    "AGENT_MESH_MCP_URL", "AGENT_MESH_INFERENCE_MODEL", "AGENT_MESH_INFERENCE_TOOLS",
    "AGENT_MESH_A2A_PEER_ID", "AGENT_MESH_A2A_SERVICE",
  ]);
  const llmOptions = core.find(entry => entry.key === "LLM_SERVER").options;
  assert.ok(llmOptions.includes("agent-mesh-inference") && llmOptions.includes("agent-mesh-a2a"));
});

test("saving Auto Listening changes only its env key and keeps the env file private", t => {
  const { saveAutoListening, isAutoListeningEnabled } = require("../../dist/config/auto-listening");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-listening-settings-"));
  const envPath = path.join(dir, ".env");
  const key = "AUTO_LISTENING_ENABLED";
  const original = process.env[key];
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
  const contents = "# AUTO_LISTENING_ENABLED=false\nAUTO_LISTENING_END_KEYWORDS=GoOdByE\nWAKE_WORD_END_KEYWORDS=EXIT\n";
  fs.writeFileSync(envPath, contents, { mode: 0o600 });
  saveAutoListening(true, envPath);
  assert.equal(isAutoListeningEnabled(), true);
  assert.equal(fs.readFileSync(envPath, "utf8"), contents + "AUTO_LISTENING_ENABLED=true\n");
  saveAutoListening(false, envPath);
  assert.equal(isAutoListeningEnabled(), false);
  assert.equal(fs.readFileSync(envPath, "utf8"), contents + "AUTO_LISTENING_ENABLED=false\n");
  assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
});

function loadChatFlow(env, conversations) {
  let configure;
  let changeConversation;
  let screenWakeCount = 0;
  const exports = {};
  const flowPath = path.join(__dirname, "../../dist/core/ChatFlow.js");
  vm.runInNewContext(fs.readFileSync(flowPath, "utf8"), {
    exports, process: { env },
    Date, Error, console: { log() {} },
    require(id) {
      if (id === "./../utils/index") return { getCurrentTimeTag: () => "" };
      if (id === "../device/display") return {
        display() {},
        publishConversation() {},
        onAutoListeningChange: callback => { configure = callback; },
        onConversationRequest: callback => { changeConversation = callback; },
      };
      if (id === "./chat-flow/conversation-transcript") {
        return require("../../dist/core/chat-flow/conversation-transcript");
      }
      if (id === "../cloud-api/llm") return { conversations };
      if (id === "../device/screen-wake") return { wakeScreen() { screenWakeCount++; } };
      if (id === "../device/wakeword") return {
        WakeWordListener: class extends require("node:events").EventEmitter {
          start() {}
          stop() {}
        },
      };
      if (id === "../utils/image") return { clearPendingCapturedImgForChat() {} };
      if (id === "../config/auto-listening") return { isAutoListeningEnabled: () => false };
      if (id === "./chat-flow/stateMachine") {
        return { FlowStateMachine: class {
          constructor(ctx) { this.ctx = ctx; }
          transitionTo(flow) { this.ctx.currentFlowName = flow; }
        } };
      }
      if (id === "./StreamResponsor") return { StreamResponser: class {} };
      if (id === "dotenv") return { config() {} };
      if (id === "../device/music-player") return { isMusicPlaying: () => false };
      return {};
    },
  });
  const flow = new exports.default();
  return { flow, configure, changeConversation, getScreenWakeCount: () => screenWakeCount };
}

test("a wake word wakes the screen only when it starts a listening session", () => {
  const { flow, getScreenWakeCount } = loadChatFlow({ WAKE_WORD_ENABLED: "true" });
  flow.wakeWordListener.emit("wake");
  assert.equal(flow.currentFlowName, "wake_listening");
  assert.equal(getScreenWakeCount(), 1);

  flow.wakeWordListener.emit("wake");
  assert.equal(getScreenWakeCount(), 1);
});

test("the Settings callback changes the live mode and each session uses its own end phrases", () => {
  const { flow, configure } = loadChatFlow({
    AUTO_LISTENING_END_KEYWORDS: " GoodBye , ALL DONE , Bye-Bye ",
    WAKE_WORD_END_KEYWORDS: " Exit ",
  });
  configure(true);
  assert.equal(flow.autoListeningEnabled, true);
  flow.startWakeSession(true);
  assert.equal(flow.currentFlowName, "wake_listening");
  assert.equal(flow.shouldEndAutoListening("GOOD BYE."), true);
  assert.equal(flow.shouldEndAutoListening("BYE BYE."), true);
  assert.equal(flow.shouldEndAutoListening("all done"), true);
  assert.equal(flow.shouldEndAutoListening("EXIT"), false);
  assert.equal(flow.shouldEndAfterAnswer("EXIT"), false);
  configure(false);
  assert.equal(flow.currentFlowName, "sleep");
  assert.equal(flow.wakeSessionActive, false);
  configure(true);
  flow.startWakeSession();
  assert.equal(flow.shouldEndAutoListening("GOODBYE."), false);
  assert.equal(flow.shouldEndAfterAnswer("GOODBYE."), false);
  assert.equal(flow.shouldEndAfterAnswer("EXIT"), true);
});

test("the Auto Listening list uses its own defaults and accepts an explicit empty list", () => {
  for (const value of [undefined, ""]) {
    const { flow, configure } = loadChatFlow({
      AUTO_LISTENING_END_KEYWORDS: value,
      WAKE_WORD_END_KEYWORDS: "QUIT",
    });
    configure(true);
    flow.startWakeSession(true);
    for (const phrase of ["BYE BYE", "GOOD BYE", "BYE FOR NOW", "STOP", "ALL DONE", "END CONVERSATION"]) {
      assert.equal(flow.shouldEndAutoListening(phrase), value === undefined, phrase);
    }
    assert.equal(flow.shouldEndAutoListening("QUIT"), false);
  }
});

test("Plus chat switching updates the live flow only while idle", () => {
  const { createSessionProvider } = require("../../dist/cloud-api/agent-mesh/sessions");
  const { conversations } = createSessionProvider(() => ({
    resetChatHistory() {}, async chatWithLLMStream() {},
  }));
  const { flow, changeConversation } = loadChatFlow({}, conversations);
  assert.equal(changeConversation().conversations.activeId, "1");
  flow.recordConversationInput("  "+ "会".repeat(40) + "\n");
  flow.transitionTo("answer");
  flow.updateAnswerDisplayText("First reply");
  flow.transitionTo("listening");
  assert.match(changeConversation({ action: "create" }).error, /idle/);
  assert.equal(conversations.list().activeId, "1");

  flow.transitionTo("sleep");
  flow.asrText = "previous conversation";
  const newChat = changeConversation({ action: "create" });
  assert.equal(newChat.conversations.activeId, "2");
  assert.equal(newChat.messages.length, 0);
  assert.equal(flow.asrText, "");
  const original = changeConversation({ action: "select", id: "1" });
  assert.equal(original.conversations.activeId, "1");
  assert.equal(original.conversations.entries[0].title, "会".repeat(35) + "…");
  assert.deepEqual(original.messages.map(message => message.role), ["user", "assistant"]);
  assert.equal(original.messages[1].text, "First reply");
  assert.match(changeConversation({ action: "select", id: "unknown" }).error, /not found/);
});
