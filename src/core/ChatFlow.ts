import {
  getCurrentTimeTag,
  getRecordFileDurationMs,
  splitSentences,
} from "./../utils/index";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { display, onAppVoiceCapture, onAutoListeningChange, onChatActiveChange, onConversationRequest, publishConversation } from "../device/display";
import { isAutoListeningEnabled } from "../config/auto-listening";
import { recognizeAudio, ttsProcessor } from "../cloud-api/server";
import { conversations, isImMode } from "../cloud-api/llm";
import { DEFAULT_EMOJI, extractEmojis } from "../utils";
import { StreamResponser } from "./StreamResponsor";
import { recordingsDir } from "../utils/dir";
import dotEnv from "dotenv";
import { WakeWordListener } from "../device/wakeword";
import { wakeScreen } from "../device/screen-wake";
import {
  WhisplayIMBridgeServer,
  type WhisplayIMApprovalRequest,
} from "../device/im-bridge";
import { FlowStateMachine } from "./chat-flow/stateMachine";
import { flowStates } from "./chat-flow/states";
import { ConversationTranscript } from "./chat-flow/conversation-transcript";
import { ChatFlowContext, FlowName } from "./chat-flow/types";
import { stopMusicPlayback, isMusicPlaying } from "../device/music-player";
import type { Status } from "../device/display";
import type { ConversationRequest, ConversationResponse, ConversationMessage } from "../type/conversation";
import { clearPendingCapturedImgForChat } from "../utils/image";

import { recordAudioManually, recordFileFormat, waitForPlaybackToStop } from "../device/audio";
import type { WebRecordingClient } from "../device/web-audio-bridge";
import { AppStudioError, type AppVoiceCapture } from "./app-studio/studio";

dotEnv.config();

const normalizeEndPhrase = (text: string): string =>
  text.toLowerCase()
    .replace(/\bgood[\s-]+bye\b/g, "goodbye")
    .replace(/\bbye[\s-]+bye\b/g, "byebye");

const defaultWakeEndKeywords = "byebye,goodbye,stop";
const defaultAutoListeningEndKeywords = "byebye,goodbye,bye for now,stop,all done,end conversation";

const parseEndKeywords = (value: string): string[] =>
  value.split(",").map(item => normalizeEndPhrase(item.trim())).filter(Boolean);

const matchesEndKeyword = (text: string, keywords: string[]): boolean => {
  const normalized = normalizeEndPhrase(text);
  return keywords.some(keyword => normalized.includes(keyword));
};

class ChatFlow implements ChatFlowContext {
  currentFlowName: FlowName = "sleep";
  recordingsDir: string = "";
  currentRecordFilePath: string = "";
  asrText: string = "";
  streamResponser: StreamResponser;
  partialThinking: string = "";
  thinkingSentences: string[] = [];
  answerId: number = 0;
  answerAbort?: AbortController;
  enableCamera: boolean = false;
  autoListeningEnabled = isAutoListeningEnabled();
  chatActive = true;
  chatCapture?: ChatFlowContext["chatCapture"];
  wakeChimePending = false;
  knowledgePrompts: string[] = [];
  wakeWordListener: WakeWordListener | null = null;
  wakeSessionActive: boolean = false;
  private wakeSessionFromButton = false;
  wakeSessionStartAt: number = 0;
  wakeSessionLastSpeechAt: number = 0;
  wakeSessionIdleTimeoutMs: number =
    parseInt(process.env.WAKE_WORD_IDLE_TIMEOUT_SEC || "60") * 1000;
  wakeRecordMaxSec: number = parseInt(
    process.env.WAKE_WORD_RECORD_MAX_SEC || "60",
  );
  private readonly wakeEndKeywords = parseEndKeywords(
    process.env.WAKE_WORD_END_KEYWORDS ?? defaultWakeEndKeywords,
  );
  private readonly autoListeningEndKeywords = parseEndKeywords(
    process.env.AUTO_LISTENING_END_KEYWORDS ?? defaultAutoListeningEndKeywords,
  );
  endAfterAnswer: boolean = false;
  whisplayIMBridge: WhisplayIMBridgeServer | null = null;
  pendingExternalReply: string = "";
  pendingExternalEmoji: string = "";
  pendingExternalImageUrl: string = "";
  pendingApprovalRequest: WhisplayIMApprovalRequest | null = null;
  currentExternalEmoji: string = "";
  stateMachine: FlowStateMachine;
  isFromWakeListening: boolean = false;
  enterMusicAfterAnswer: boolean = false;
  musicDisplayText: string = "";
  toolDisplayText: string = "";
  answerDisplayText: string = "";
  recordingRecognition?: ChatFlowContext["recordingRecognition"];
  private toolDisplayItems: {
    id: string;
    name: string;
    anchorIndex: number;
    startedAt: number;
    elapsedSeconds?: number;
    timer?: ReturnType<typeof setInterval>;
    backgroundJobId?: string;
  }[] = [];
  private toolDisplaySeq = 0;
  private answerDisplayTimer?: ReturnType<typeof setTimeout>;
  private lastAnswerDisplayAt = 0;
  private readonly transcript = new ConversationTranscript();
  private transcriptReplyKey?: string;
  private pendingImConversations: { answerId: number; id: string }[] = [];
  private externalReplySequence = 0;
  private cancelAppVoice?: () => void;
  private shutdownPromise: Promise<void> | null = null;

  constructor(options: { enableCamera?: boolean } = {}) {
    console.log(`[${getCurrentTimeTag()}] ChatBot started.`);
    this.recordingsDir = recordingsDir;
    this.stateMachine = new FlowStateMachine(this, flowStates);
    this.streamResponser = new StreamResponser(
      ttsProcessor,
      (sentences: string[]) => {
        if (!this.isAnswerFlow()) return;
        const fullText = sentences.join(" ");
        let emoji = DEFAULT_EMOJI;
        if (this.currentFlowName === "external_answer") {
          emoji = this.currentExternalEmoji || extractEmojis(fullText) || emoji;
        } else {
          emoji = extractEmojis(fullText) || emoji;
        }
        display({
          status: "answering",
          emoji,
          RGB: "#0000ff",
          scroll_speed: 3,
        });
      },
      (text: string) => {
        if (!this.isAnswerFlow()) return;
        if (!this.answerDisplayText) {
          this.updateAnswerDisplayText(text || "");
        }
      },
      ({ charEnd, durationMs }) => {
        if (!this.isAnswerFlow()) return;
        if (!durationMs || durationMs <= 0) return;
        display({
          scroll_sync: {
            char_end: charEnd,
            duration_ms: durationMs,
          },
        });
      }
    );
    if (options?.enableCamera) {
      this.enableCamera = true;
    }

    onAppVoiceCapture(this.startAppVoiceCapture);
    onChatActiveChange(this.setChatActive);
    onAutoListeningChange(this.setAutoListening);
    if (conversations) onConversationRequest(this.handleConversationRequest);
    this.transitionTo("sleep");

    const wakeEnabled = (process.env.WAKE_WORD_ENABLED || "").toLowerCase();
    if (wakeEnabled === "true") {
      this.wakeWordListener = new WakeWordListener();
      this.wakeWordListener.on("wake", () => {
        if (this.chatActive && !this.shutdownPromise && this.currentFlowName === "sleep" && !this.chatCapture) {
          wakeScreen();
          this.startWakeSession();
        }
      });
      void this.resumeWakeWordWhenIdle();
    }

    if (isImMode) {
      this.whisplayIMBridge = new WhisplayIMBridgeServer();
      this.whisplayIMBridge.on(
        "reply",
        (payload: { reply: string; emoji?: string; imagePath?: string; conversationId?: string }) => {
          const list = conversations?.list();
          const index = payload.conversationId
            ? this.pendingImConversations.findIndex(entry => entry.id === payload.conversationId)
            : 0;
          const pending = index >= 0 ? this.pendingImConversations.splice(index, 1)[0] : undefined;
          const id = payload.conversationId ?? pending?.id ?? list?.activeId;
          if (list && id && id !== list.activeId) {
            if (list.entries.some(entry => entry.id === id)) {
              this.transcript.add(id, { key: `${++this.externalReplySequence}:im`, role: "assistant", text: payload.reply });
            }
            return;
          }
          this.pendingExternalReply = payload.reply;
          this.pendingExternalEmoji = payload.emoji || "";
          this.pendingExternalImageUrl = payload.imagePath || "";
          this.transitionTo("external_answer");
        },
      );
      this.whisplayIMBridge.on(
        "status",
        (payload: { status: string; emoji?: string; text?: string; tool?: string }) => {
          const statusText = payload.tool
            ? `[${payload.tool}] ${payload.text || ""}`
            : payload.text || "";
          const textInputEnabled =
            payload.status === "idle" && this.currentFlowName === "sleep";
          const statusMap: Record<string, Partial<Status>> = {
            thinking: {
              status: "Thinking",
              emoji: payload.emoji || "🤔",
              text: statusText,
              RGB: "#ff6800",
              scroll_speed: 6,
              text_input_enabled: false,
            },
            tool_calling: {
              status: "Tool calling",
              emoji: payload.emoji || "🔧",
              text: statusText,
              RGB: "#ff6800",
              scroll_speed: 4,
              text_input_enabled: false,
            },
            answering: {
              status: "answering...",
              emoji: payload.emoji || "💬",
              RGB: "#00c8a3",
              text_input_enabled: false,
            },
            idle: {
              status: "idle",
              emoji: payload.emoji || "😊",
              RGB: "#000055",
              text_input_enabled: textInputEnabled,
            },
          };
          const displayPayload = statusMap[payload.status] || {
            status: payload.status,
            emoji: payload.emoji || "🤖",
            text: statusText,
            RGB: "#ff6800",
            text_input_enabled: false,
          };
          display(displayPayload);
        },
      );
      this.whisplayIMBridge.on(
        "approval",
        (request: WhisplayIMApprovalRequest) => {
          if (this.pendingApprovalRequest) {
            request.respond(false);
            return;
          }
          this.pendingApprovalRequest = request;
          this.transitionTo("approval");
        },
      );
      this.whisplayIMBridge.start();
    }
  }

  private startAppVoiceCapture = (
    client: WebRecordingClient,
    onListening: () => void,
  ): AppVoiceCapture => {
    if (this.currentFlowName !== "sleep" || this.cancelAppVoice || this.shutdownPromise) {
      throw new AppStudioError("Wait until Whisplay is idle to record an app request.");
    }

    const file = path.join(this.recordingsDir, `app-${randomUUID()}.${recordFileFormat}`);
    let recording: ReturnType<typeof recordAudioManually> | undefined;
    let stopped = false;
    let canceled = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      recording?.stop();
    };
    const cancel = () => {
      canceled = true;
      stop();
    };
    this.cancelAppVoice = cancel;
    const chatCaptureClosed = this.chatCapture?.closed;
    this.transitionTo("app_voice");
    const wakeWordStopped = this.pauseWakeWordListener();
    const timer = setTimeout(stop, 60_000);
    const result = (async () => {
      try {
        await Promise.all([chatCaptureClosed, wakeWordStopped, waitForPlaybackToStop()]);
        if (stopped) return canceled ? undefined : "";
        recording = recordAudioManually(file, undefined, client);
        onListening();
        await recording.result;
        clearTimeout(timer);
        if (canceled) return;
        return (await this.recognizeAudio(file))?.trim() || "";
      } catch {
        if (!canceled) throw new AppStudioError("Could not record or transcribe the app request.");
      } finally {
        clearTimeout(timer);
        await rm(file, { force: true }).catch(() => {});
        this.cancelAppVoice = undefined;
        if (this.currentFlowName === "app_voice" && !this.shutdownPromise) this.transitionTo("sleep");
      }
    })();
    return { result: result.then(text => canceled ? undefined : text), stop, cancel };
  };

  async recognizeAudio(path: string, isFromAutoListening?: boolean): Promise<string> {
    if (!isFromAutoListening && (await getRecordFileDurationMs(path)) < 500) {
      console.log("Record audio too short, skipping recognition.");
      return Promise.resolve("");
    }
    console.time(`[ASR time]`);
    const result = await recognizeAudio(path);
    console.timeEnd(`[ASR time]`);
    return result;
  }

  partialThinkingCallback = (partialThinking: string): void => {
    this.partialThinking += partialThinking;
    const { sentences, remaining } = splitSentences(this.partialThinking);
    if (sentences.length > 0) {
      this.thinkingSentences.push(...sentences);
      const displayText = this.thinkingSentences.join(" ");
      display({
        status: "Thinking",
        emoji: "🤔",
        text: displayText,
        RGB: "#ff6800", // yellow
        scroll_speed: 6,
      });
    }
    this.partialThinking = remaining;
  };

  transitionTo = (flowName: FlowName): void => {
    if (this.currentFlowName === "app_voice" && flowName !== "app_voice") this.cancelAppVoice?.();
    if (this.isAnswerFlow() && flowName !== this.currentFlowName) this.recordConversationReply();
    if (this.currentFlowName === "answer" && flowName !== "answer") {
      this.answerAbort?.abort();
      this.answerAbort = undefined;
    }
    if (this.currentFlowName === "wake_listening") this.chatCapture?.cancel();
    if (this.currentFlowName === "listening" && flowName !== "asr") this.chatCapture?.cancel();
    if (!(flowName === "asr" &&
      (this.currentFlowName === "listening" || this.currentFlowName === "wake_listening"))) {
      this.recordingRecognition?.cancel();
      this.recordingRecognition = undefined;
    }
    if (flowName !== "music" && isMusicPlaying()) {
      stopMusicPlayback();
    }
    if (flowName !== "sleep") {
      void this.wakeWordListener?.stop();
    }
    console.log(`[${getCurrentTimeTag()}] switch to:`, flowName);
    this.stateMachine.transitionTo(flowName);
    if (flowName === "sleep") void this.resumeWakeWordWhenIdle();
    display({ text_input_enabled: flowName === "sleep" });
  };

  private handleConversationRequest = (request?: ConversationRequest): ConversationResponse => {
    if (!conversations) return { conversations: null };
    const current = conversations.list();
    if (!request || (request.action === "select" && current.activeId === request.id)) {
      return this.currentConversation();
    }
    if (this.currentFlowName !== "sleep" || this.chatCapture) {
      return { ...this.currentConversation(), error: "Wait until Whisplay is idle to switch conversations." };
    }

    try {
      conversations.change(request);
    } catch (error) {
      return { ...this.currentConversation(), error: error instanceof Error ? error.message : "Unable to switch conversations." };
    }

    this.answerId += 1;
    this.knowledgePrompts = [];
    this.asrText = "";
    clearPendingCapturedImgForChat();
    display({ text: "", image: "", image_icon_visible: false, tool_placeholders: {} });
    this.transitionTo("sleep");
    return this.currentConversation();
  };

  private currentConversation(): ConversationResponse {
    if (!conversations) return { conversations: null };
    const list = conversations.list();
    return { conversations: this.transcript.withTitles(list), messages: this.transcript.list(list.activeId) };
  }

  getActiveConversationId = (): string | undefined => {
    const id = conversations?.list().activeId;
    if (isImMode && id) this.pendingImConversations.push({ id, answerId: this.answerId });
    return id;
  };

  discardExternalConversationRequest = (answerId: number): void => {
    this.pendingImConversations = this.pendingImConversations.filter(entry => entry.answerId !== answerId);
  };

  recordConversationInput = (text: string): void => {
    this.transcriptReplyKey = `${this.answerId}:assistant`;
    this.recordConversationMessage({ key: `${this.answerId}:user`, role: "user", text });
  };

  recordExternalConversationReply = (): void => {
    this.transcriptReplyKey = `${++this.externalReplySequence}:im`;
  };

  private recordConversationReply(): void {
    if (this.transcriptReplyKey) {
      const message: ConversationMessage = {
        key: this.transcriptReplyKey,
        role: "assistant",
        text: this.answerDisplayText,
      };
      if (this.toolDisplayItems.length) {
        message.tool_display = {
          text: this.composeAnswerDisplayText(),
          placeholders: this.getToolPlaceholders(),
        };
      }
      this.recordConversationMessage(message);
    }
  }

  private recordConversationMessage(message: ConversationMessage): void {
    if (!conversations) return;
    const list = conversations.list();
    const id = list.activeId;
    const { changed, titled } = this.transcript.add(id, message);
    if (titled) publishConversation({ conversations: this.transcript.withTitles(list) });
    if (changed) publishConversation({ id, message });
  }

  isAnswerFlow = (): boolean => {
    return (
      this.currentFlowName === "answer" ||
      this.currentFlowName === "external_answer"
    );
  };

  composeAnswerDisplayText = (text?: string): string => {
    const answerText = text ?? this.answerDisplayText;
    if (this.toolDisplayItems.length === 0) {
      return answerText || "";
    }
    const sortedItems = [...this.toolDisplayItems].sort((a, b) => {
      if (a.anchorIndex !== b.anchorIndex) {
        return a.anchorIndex - b.anchorIndex;
      }
      return a.startedAt - b.startedAt;
    });
    let result = "";
    let cursor = 0;
    sortedItems.forEach((item) => {
      const anchorIndex = Math.min(Math.max(item.anchorIndex, 0), answerText.length);
      if (anchorIndex > cursor) {
        result += answerText.slice(cursor, anchorIndex);
        cursor = anchorIndex;
      }
      const needsSeparatorBefore =
        result.length > 0 && !/[\s\n]$/.test(result);
      const needsSeparatorAfter =
        anchorIndex < answerText.length && !/^[\s\n]/.test(answerText.slice(anchorIndex));
      result += `${needsSeparatorBefore ? " " : ""}{tool:${item.id}}${needsSeparatorAfter ? " " : ""}`;
    });
    result += answerText.slice(cursor);
    return result;
  };

  private formatToolDisplayItem = (item: {
    name: string;
    elapsedSeconds?: number;
  }): string =>
    item.elapsedSeconds && item.elapsedSeconds >= 10
      ? `% ${item.name} ${item.elapsedSeconds}s...`
      : `% ${item.name}...`;

  private refreshToolDisplayText = (): void => {
    this.toolDisplayText = this.toolDisplayItems
      .map((item) => this.formatToolDisplayItem(item))
      .join("");
  };

  private getToolPlaceholders = (): Record<string, string> =>
    Object.fromEntries(
      this.toolDisplayItems.map((item) => [
        item.id,
        this.formatToolDisplayItem(item),
      ]),
    );

  private updateAnswerDisplay = (immediate = false): void => {
    const render = () => {
      this.answerDisplayTimer = undefined;
      if (!this.isAnswerFlow()) return;
      this.lastAnswerDisplayAt = Date.now();
      this.recordConversationReply();
      display({
        status: "answering",
        text: this.composeAnswerDisplayText(),
        tool_placeholders: this.getToolPlaceholders(),
        scroll_speed: 3,
      });
    };
    if (immediate || Date.now() - this.lastAnswerDisplayAt >= 80) {
      if (this.answerDisplayTimer) {
        clearTimeout(this.answerDisplayTimer);
        this.answerDisplayTimer = undefined;
      }
      render();
      return;
    }
    if (this.answerDisplayTimer) {
      return;
    }
    this.answerDisplayTimer = setTimeout(render, 80);
  };

  updateAnswerDisplayText = (text: string): void => {
    if (!this.isAnswerFlow()) return;
    this.answerDisplayText = text || "";
    this.updateAnswerDisplay();
  };

  appendToolCallDisplay = (functionName: string): void => {
    const item = {
      id: `t${++this.toolDisplaySeq}`,
      name: functionName,
      anchorIndex: this.answerDisplayText.length,
      startedAt: Date.now(),
      elapsedSeconds: undefined as number | undefined,
      timer: undefined as ReturnType<typeof setInterval> | undefined,
    };
    item.timer = setInterval(() => {
      const elapsedSeconds = Math.floor((Date.now() - item.startedAt) / 1000);
      if (elapsedSeconds < 10 || item.elapsedSeconds === elapsedSeconds) {
        return;
      }
      item.elapsedSeconds = elapsedSeconds;
      this.refreshToolDisplayText();
      if (this.isAnswerFlow()) this.recordConversationReply();
      display({ tool_placeholders: this.getToolPlaceholders() });
    }, 1000);
    this.toolDisplayItems.push(item);
    this.refreshToolDisplayText();
    this.updateAnswerDisplay(true);
  };

  finishToolCallDisplay = (functionName: string): void => {
    const item = [...this.toolDisplayItems]
      .reverse()
      .find((candidate) => candidate.name === functionName && candidate.timer);
    if (!item) {
      this.toolDisplayItems.push({
        id: `t${++this.toolDisplaySeq}`,
        name: functionName,
        anchorIndex: this.answerDisplayText.length,
        startedAt: Date.now(),
        elapsedSeconds: undefined,
        timer: undefined,
      });
      this.refreshToolDisplayText();
      this.updateAnswerDisplay(true);
      return;
    }
    if (item.timer) {
      clearInterval(item.timer);
      item.timer = undefined;
    }
    const elapsedSeconds = Math.floor((Date.now() - item.startedAt) / 1000);
    item.elapsedSeconds = elapsedSeconds >= 10 ? elapsedSeconds : undefined;
    this.refreshToolDisplayText();
    this.updateAnswerDisplay(true);
  };

  keepCommandToolDisplayRunning = (jobId: string): void => {
    const item = [...this.toolDisplayItems]
      .reverse()
      .find((candidate) => candidate.name === "runCommand" && candidate.timer);
    if (!item) {
      return;
    }
    item.backgroundJobId = jobId;
    this.refreshToolDisplayText();
    this.updateAnswerDisplay(true);
  };

  finishCommandToolDisplay = (jobId: string): void => {
    let item = [...this.toolDisplayItems]
      .reverse()
      .find((candidate) => candidate.backgroundJobId === jobId && candidate.timer);
    if (!item) {
      item = [...this.toolDisplayItems]
        .reverse()
        .find((candidate) => candidate.name === "runCommand" && candidate.timer);
    }
    if (!item) {
      return;
    }
    if (item.timer) {
      clearInterval(item.timer);
      item.timer = undefined;
    }
    const elapsedSeconds = Math.floor((Date.now() - item.startedAt) / 1000);
    item.elapsedSeconds = elapsedSeconds >= 10 ? elapsedSeconds : undefined;
    this.refreshToolDisplayText();
    this.updateAnswerDisplay(true);
  };

  resetToolCallDisplay = (): void => {
    this.toolDisplayItems.forEach((item) => {
      if (item.timer) {
        clearInterval(item.timer);
      }
    });
    if (this.answerDisplayTimer) {
      clearTimeout(this.answerDisplayTimer);
      this.answerDisplayTimer = undefined;
    }
    this.toolDisplayItems = [];
    this.toolDisplayText = "";
    this.toolDisplaySeq = 0;
    this.lastAnswerDisplayAt = 0;
  };

  streamExternalReply = async (text: string, emoji?: string): Promise<void> => {
    const turn = this.answerId;
    const isCurrent = () => this.answerId === turn && this.currentFlowName === "external_answer";
    if (!text) {
      this.streamResponser.endPartial();
      return;
    }
    if (emoji) {
      display({
        status: "answering",
        emoji,
        scroll_speed: 3,
      });
    }
    const { sentences, remaining } = splitSentences(text);
    const parts = [...sentences];
    if (remaining.trim()) {
      parts.push(remaining);
    }
    for (const part of parts) {
      if (!isCurrent()) return;
      this.streamResponser.partial(part);
      this.updateAnswerDisplayText(`${this.answerDisplayText}${part}`);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    if (isCurrent()) this.streamResponser.endPartial();
  };

  startWakeSession = (fromButton = false): void => {
    if (!this.chatActive) return;
    this.wakeSessionActive = true;
    this.wakeSessionFromButton = fromButton;
    this.wakeSessionStartAt = Date.now();
    this.wakeSessionLastSpeechAt = this.wakeSessionStartAt;
    this.endAfterAnswer = false;
    this.wakeChimePending = true;
    this.transitionTo("wake_listening");
  };

  pauseWakeWordListener = async (): Promise<void> => {
    await this.wakeWordListener?.stop();
  };

  private async resumeWakeWordWhenIdle(): Promise<void> {
    await this.chatCapture?.closed;
    if (this.chatActive && !this.shutdownPromise && this.currentFlowName === "sleep") {
      this.wakeWordListener?.start();
    }
  }

  private setChatActive = (active: boolean): void => {
    if (this.chatActive === active) return;
    this.chatActive = active;
    if (active) {
      void this.resumeWakeWordWhenIdle();
    } else {
      void this.pauseWakeWordListener();
      this.endWakeSession();
      if (this.currentFlowName === "listening" || this.currentFlowName === "wake_listening") {
        this.transitionTo("sleep");
      }
    }
  };

  shutdown = (): Promise<void> => {
    if (this.shutdownPromise) return this.shutdownPromise;

    this.shutdownPromise = (async () => {
      this.cancelAppVoice?.();
      this.answerAbort?.abort();
      this.recordingRecognition?.cancel();
      this.recordingRecognition = undefined;
      this.chatCapture?.cancel();
      this.endWakeSession();
      await this.wakeWordListener?.stop();
      await this.chatCapture?.closed;
      this.whisplayIMBridge?.stop();
      this.whisplayIMBridge = null;
    })();

    return this.shutdownPromise;
  };

  endWakeSession = (): void => {
    this.wakeSessionActive = false;
    this.wakeSessionFromButton = false;
    this.wakeChimePending = false;
    this.endAfterAnswer = false;
  };

  private setAutoListening = (enabled: boolean): void => {
    if (enabled === this.autoListeningEnabled) return;
    this.autoListeningEnabled = enabled;
    if (!enabled && this.wakeSessionFromButton) {
      this.endWakeSession();
      if (this.currentFlowName === "wake_listening") this.transitionTo("sleep");
    } else if (this.currentFlowName === "sleep") {
      this.transitionTo("sleep");
    }
  };

  shouldContinueWakeSession = (): boolean => {
    if (!this.wakeSessionActive) return false;
    const last = this.wakeSessionLastSpeechAt || this.wakeSessionStartAt;
    return Date.now() - last < this.wakeSessionIdleTimeoutMs;
  };

  shouldEndAutoListening = (text: string): boolean =>
    this.wakeSessionFromButton && matchesEndKeyword(text, this.autoListeningEndKeywords);

  shouldEndAfterAnswer = (text: string): boolean =>
    this.wakeSessionActive && !this.wakeSessionFromButton &&
    matchesEndKeyword(text, this.wakeEndKeywords);
}

export default ChatFlow;
