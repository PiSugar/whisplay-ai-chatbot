const conversationBtn = document.getElementById("conversationBtn");
const conversationOverlay = document.getElementById("conversationOverlay");
const conversationClose = document.getElementById("conversationClose");
const conversationList = document.getElementById("conversationList");
const newConversationBtn = document.getElementById("newConversationBtn");
const conversationError = document.getElementById("conversationError");
let conversations = null;
let conversationPending = false;
let conversationIdle = false;
let transcriptId;
let hasTranscript = false;
let latestDisplayState;
let lastChatStatusText = "";
const bubbleNodes = new Map();
const conversationDateFormat = new Intl.DateTimeFormat("en-US", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function conversationTime(createdAt) {
  if (!Number.isFinite(createdAt)) return "";
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? "" : conversationDateFormat.format(date).replace(", ", " ");
}

// ── DOM references ──────────────────────────────────────────────────────────
const statusText = document.getElementById("statusText");
const emojiText = document.getElementById("emojiText");
const textContent = document.getElementById("textContent");
const textViewport = document.querySelector(".text-viewport");
let conversationDragging = false;
const chatMessages = document.getElementById("chatMessages");
const chatStatus = document.getElementById("chatStatus");
const commandTerminal = document.getElementById("commandTerminal");
const displayModeSetting = document.getElementById("displayModeSetting");
const batteryFill = document.getElementById("batteryFill");
const batteryShell = document.getElementById("batteryShell");
const batteryText = document.getElementById("batteryText");
const netIcon = document.getElementById("netIcon");
const vpnIcon = document.getElementById("vpnIcon");
const imageIcon = document.getElementById("imageIcon");
const ragIcon = document.getElementById("ragIcon");
const ledDot = document.getElementById("ledDot");
const recordBtn = document.getElementById("recordBtn");
const dim = document.getElementById("dim");
const imageLayer = document.getElementById("imageLayer");
const imageDisplay = document.getElementById("imageDisplay");
const screen = document.querySelector(".screen");
const hatPlusShell = document.getElementById("hatPlusShell");
const menuBtn = document.getElementById("menuBtn");
const cameraEntryBtn = document.getElementById("cameraEntryBtn");
const cameraUi = document.getElementById("cameraUi");
const cameraPreviewError = document.getElementById("cameraPreviewError");
const cameraRotateBtn = document.getElementById("cameraRotateBtn");
const cameraBackBtn = document.getElementById("cameraBackBtn");
const cameraShutterBtn = document.getElementById("cameraShutterBtn");
const focusRing = document.getElementById("focusRing");
const menuOverlay = document.getElementById("menuOverlay");
const menuClose = document.getElementById("menuClose");
const volumeSlider = document.getElementById("volumeSlider");
const volumeValue = document.getElementById("volumeValue");
const autoListeningToggle = document.getElementById("autoListeningToggle");
const autoListeningError = document.getElementById("autoListeningError");
const kioskAppParams = new URLSearchParams(window.location.search);
const isAppKiosk = kioskAppParams.get("appKiosk") === "1";
const rotationSetting = document.getElementById("rotationSetting");
const rotationOptions = [...rotationSetting.querySelectorAll("input")];
const rotationError = document.getElementById("rotationError");
const exitAppBtn = document.getElementById("exitAppBtn");
const exitConfirm = document.getElementById("exitConfirm");
const exitCancelBtn = document.getElementById("exitCancelBtn");
const exitConfirmBtn = document.getElementById("exitConfirmBtn");
const musicBar = document.getElementById("musicBar");
const musicElapsed = document.getElementById("musicElapsed");
const musicTotal = document.getElementById("musicTotal");
const musicFill = document.getElementById("musicFill");

// ── Text state ──────────────────────────────────────────────────────────────
let lastText = "";
let lastSourceText = "";
let lastImageRevision = -1;
let isPressed = false;
let lastChatActive;

// ── Helpers ─────────────────────────────────────────────────────────────────
function setIconVisible(el, visible) {
  el.style.display = visible ? "block" : "none";
}

function rgb565ToRgb(color) {
  const r = (color >> 11) & 0x1f;
  const g = (color >> 5) & 0x3f;
  const b = color & 0x1f;
  return [
    Math.round((r * 255) / 31),
    Math.round((g * 255) / 63),
    Math.round((b * 255) / 31),
  ];
}

function normalizeColor(value) {
  if (typeof value === "number") {
    const rgb = rgb565ToRgb(value);
    return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  }
  if (typeof value === "string" && value.length > 0) {
    return value.startsWith("#") ? value : `#${value}`;
  }
  return "#44f28a";
}

function emojiToSvgUrl(emoji) {
  const codepoints = [...emoji]
    .map((c) => c.codePointAt(0).toString(16))
    .join("-");
  return `/emoji-svg/${codepoints}.svg`;
}

// Append text with emojis replaced by SVG images (same set as the emoji-area).
function appendTextWithEmoji(text, container) {
  if (!text) return;
  // Match keycaps, flags, and pictographs with modifiers or joiners.
  const emojiRe = /(?:[#*0-9]\uFE0F?\u20E3|\p{RI}{2}|\p{ExtPict}(?:\p{EMod}|\uFE0F|\u200D(?:\p{ExtPict}|\p{RI}{2}))*)/gu;
  let lastIdx = 0;
  let m;
  while ((m = emojiRe.exec(text)) !== null) {
    if (m.index > lastIdx) {
      container.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
    }
    const emoji = m[0];
    const img = document.createElement('img');
    img.className = 'inline-emoji';
    img.src = emojiToSvgUrl(emoji);
    img.alt = emoji;
    img.draggable = false;
    img.onerror = function () {
      const stripped = emoji.replace(/\uFE0F/g, '');
      if (stripped !== emoji) {
        this.src = emojiToSvgUrl(stripped);
        this.onerror = function () { this.replaceWith(document.createTextNode(emoji)); };
      } else {
        this.replaceWith(document.createTextNode(emoji));
      }
    };
    container.appendChild(img);
    lastIdx = emojiRe.lastIndex;
  }
  if (lastIdx < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function renderInlineText(container, text) {
  const fragment = document.createDocumentFragment();
  appendTextWithEmoji(text, fragment);
  container.replaceChildren(fragment);
}

let lastEmoji = "";

function updateEmoji(emoji) {
  if (emoji === lastEmoji) return;
  lastEmoji = emoji;
  if (!emoji) {
    emojiText.textContent = "…";
    return;
  }
  const img = document.createElement("img");
  img.className = "emoji-image";
  img.src = emojiToSvgUrl(emoji);
  img.alt = emoji;
  img.decoding = "async";
  img.draggable = false;
  img.onerror = function () {
    // Try without variant selectors (fe0f)
    const stripped = emoji.replace(/\uFE0F/g, "");
    if (stripped !== emoji) {
      const img2 = document.createElement("img");
      img2.className = "emoji-image";
      img2.src = emojiToSvgUrl(stripped);
      img2.alt = emoji;
      img2.decoding = "async";
      img2.draggable = false;
      img2.onerror = function () {
        emojiText.textContent = "…";
      };
      emojiText.innerHTML = "";
      emojiText.appendChild(img2);
    } else {
      emojiText.textContent = "…";
    }
  };
  emojiText.innerHTML = "";
  emojiText.appendChild(img);
}

// ── Tool tags and native text scrolling ─────────────────────────────────────
const TOOL_TAG_RE = /[%％﹪]\s*([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)(?:\s+([0-9]+s))?/gi;
const TOOL_PLACEHOLDER_RE = /\{tool:([A-Za-z0-9_-]+)\}/g;

function applyToolPlaceholders(text, placeholders) {
  const source = text || "";
  if (!placeholders || typeof placeholders !== "object") {
    return source.replace(TOOL_PLACEHOLDER_RE, "");
  }
  return source.replace(TOOL_PLACEHOLDER_RE, (_, key) => {
    const value = placeholders[key];
    return typeof value === "string" ? value : "";
  });
}

function isToolArgToken(token) {
  return /^[A-Za-z0-9_./:=+-]+$/.test(token);
}

function consumeTailAfterMarker(value, toolName = "") {
  const markerTail = value.replace(/^[ \t]+/, "");
  if (markerTail.startsWith("...")) {
    return { tail: markerTail.slice(3).replace(/^[ \t:\-—,，.。…]+/, ""), extraCount: 0 };
  }
  if (markerTail.startsWith("…")) {
    return { tail: markerTail.slice(1).replace(/^[ \t:\-—,，.。…]+/, ""), extraCount: 0 };
  }

  let tail = value.replace(/^[ \t:\-—,，.。…]+/, "");
  if (!tail) return { tail: "", extraCount: 0 };

  let extraCount = 0;
  let consumedCurrentArg = false;
  while (tail) {
    const parts = tail.split(/\s+/, 2);
    const first = parts[0];
    const rest = tail.slice(first.length).replace(/^[\s:\-—,，.。…]+/, "");
    if (toolName && first.toLowerCase() === toolName.toLowerCase()) {
      extraCount += 1;
      tail = rest;
      const nextParts = tail.split(/\s+/, 2);
      if (nextParts[0] && isToolArgToken(nextParts[0])) {
        tail = tail.slice(nextParts[0].length).replace(/^[\s:\-—,，.。…]+/, "");
      }
      continue;
    }
    if (!consumedCurrentArg && isToolArgToken(first)) {
      consumedCurrentArg = true;
      tail = rest;
      continue;
    }
    return { tail, extraCount };
  }
  return { tail: "", extraCount };
}

function createToolTagNode(label, count, elapsed = "") {
  const tag = document.createElement("span");
  tag.className = "tool-tag";

  const name = document.createElement("span");
  name.className = "tool-tag-name";
  name.textContent = label;
  tag.appendChild(name);

  if (count > 1) {
    const countNode = document.createElement("span");
    countNode.className = "tool-tag-count";
    countNode.textContent = `x${count}`;
    tag.appendChild(countNode);
  }
  if (elapsed) {
    const elapsedNode = document.createElement("span");
    elapsedNode.className = "tool-tag-elapsed";
    elapsedNode.textContent = elapsed;
    tag.appendChild(elapsedNode);
  }
  return tag;
}

function renderToolTaggedText(container, text) {
  const fragment = document.createDocumentFragment();
  let pendingToolName = "";
  let pendingToolCount = 0;
  let pendingToolElapsed = "";

  const flushToolTag = () => {
    if (!pendingToolName || pendingToolCount <= 0) return;
    fragment.appendChild(
      createToolTagNode(pendingToolName, pendingToolCount, pendingToolElapsed),
    );
    pendingToolName = "";
    pendingToolCount = 0;
    pendingToolElapsed = "";
  };

  const appendToolTag = (name, elapsed = "") => {
    if (pendingToolName && pendingToolName !== name) flushToolTag();
    pendingToolName = name;
    pendingToolCount += 1;
    if (elapsed) pendingToolElapsed = elapsed;
  };

  const appendText = (value) => appendTextWithEmoji(value, fragment);
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  lines.forEach((rawLine, lineIndex) => {
    TOOL_TAG_RE.lastIndex = 0;
    const matches = [...rawLine.matchAll(TOOL_TAG_RE)];
    if (lineIndex > 0) {
      flushToolTag();
      appendText("\n");
    }
    if (matches.length === 0) {
      flushToolTag();
      appendText(rawLine);
      return;
    }

    const before = rawLine.slice(0, matches[0].index);
    if (before.trim()) {
      flushToolTag();
      appendText(before);
    }

    let cursor = matches[0].index;
    matches.forEach((match) => {
      const between = rawLine.slice(cursor, match.index);
      const consumed = consumeTailAfterMarker(between, pendingToolName);
      for (let i = 0; i < consumed.extraCount; i += 1) appendToolTag(pendingToolName);
      if (consumed.tail.trim()) {
        flushToolTag();
        appendText(consumed.tail);
      }
      appendToolTag(match[1], match[2] || "");
      cursor = match.index + match[0].length;
    });

    const consumed = consumeTailAfterMarker(rawLine.slice(cursor), pendingToolName);
    for (let i = 0; i < consumed.extraCount; i += 1) appendToolTag(pendingToolName);
    if (consumed.tail.trim()) {
      flushToolTag();
      appendText(consumed.tail);
    }
  });

  flushToolTag();
  container.replaceChildren(fragment);
}

function isNearTextBottom(viewport) {
  return !conversationDragging &&
    viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4;
}

function jumpTextToBottom(viewport) {
  viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
}

function updateText(text, toolPlaceholders) {
  const viewport = document.querySelector(".text-viewport");
  if (!viewport) return;

  const sourceText = text || "";
  const nextText = applyToolPlaceholders(sourceText, toolPlaceholders);
  if (nextText === lastText && sourceText === lastSourceText) return;

  const sourceIsContinuation = sourceText.startsWith(lastSourceText);
  const isNewText = sourceText !== lastSourceText && !sourceIsContinuation;
  const shouldFollowBottom = isNearTextBottom(viewport) || isNewText;
  renderToolTaggedText(textContent, nextText);
  lastText = nextText;
  lastSourceText = sourceText;

  if (shouldFollowBottom && !textContent.hidden) jumpTextToBottom(viewport);
}

// ── WebSocket ───────────────────────────────────────────────────────────────
let ws = null;
let reconnectTimer = null;
let cameraTimer = null;
let volumeFetchPending = false;
let cameraModeActive = false;
let focusPointerStart = null;

function formatMusicTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min + ":" + (sec < 10 ? "0" : "") + sec;
}

function updateMusicBar(progress, durationMs) {
  const hasMusic = typeof progress === "number" && progress >= 0;
  musicBar.classList.toggle("visible", hasMusic);
  if (!hasMusic) return;
  const p = Math.min(1, Math.max(0, progress));
  const dur = durationMs || 0;
  musicFill.style.width = (p * 100).toFixed(1) + "%";
  musicElapsed.textContent = formatMusicTime(dur * p);
  musicTotal.textContent = formatMusicTime(dur);
}

function updateCommandTerminal(text = "") {
  if (commandTerminal.textContent !== text) commandTerminal.textContent = text;
  commandTerminal.hidden = !text;
}

function applyState(data) {
  conversationIdle = data?.status === "idle";
  updateConversationControls();
  if (!data || !data.ready) return;

  statusText.textContent = data.status || "";
  updateEmoji(data.emoji || "");
  const followBottom = isNearTextBottom(textViewport);
  latestDisplayState = data;
  updateText(data.text || "", data.tool_placeholders);
  updateChatStatus();
  updateCommandTerminal(data.terminal_text);
  if (followBottom) jumpTextToBottom(textViewport);

  // LED dot
  const ledColor = normalizeColor(data.RGB);
  ledDot.style.background = ledColor;
  ledDot.style.boxShadow = `0 0 8px ${ledColor}`;

  // Battery
  const batteryLevel = typeof data.battery_level === "number" ? data.battery_level : null;
  if (batteryLevel === null) {
    batteryText.textContent = "--%";
    batteryFill.style.width = "0%";
  } else {
    batteryText.textContent = `${batteryLevel}%`;
    batteryFill.style.width = `${Math.min(100, Math.max(0, batteryLevel))}%`;
  }
  batteryFill.style.background = normalizeColor(data.battery_color);
  const charging = data.battery_charging === true;
  batteryShell.dataset.charging = String(charging);
  batteryShell.setAttribute("aria-label", charging ? "Battery charging" : "Battery");

  // Icons
  setIconVisible(netIcon, Boolean(data.network_connected));
  setIconVisible(vpnIcon, Boolean(data.vpn_connected));
  setIconVisible(imageIcon, Boolean(data.image_icon_visible));
  setIconVisible(ragIcon, Boolean(data.rag_icon_visible));

  // Music progress bar
  updateMusicBar(data.music_progress, data.music_duration_ms);

  // Brightness dim
  const dimOpacity = Math.max(0, Math.min(1, (100 - (data.brightness ?? 100)) / 100));
  dim.style.opacity = dimOpacity.toFixed(2);

  // Camera mode
  cameraModeActive = Boolean(data.camera_mode);
  syncChatActive();
  const cameraEntryVisible = Boolean(data.camera_available) && !cameraModeActive && data.status === "idle";
  cameraEntryBtn.classList.toggle("available", cameraEntryVisible);
  screen.classList.toggle("camera-active", cameraModeActive);
  imageLayer.classList.toggle("camera-preview", cameraModeActive);
  cameraUi.setAttribute("aria-hidden", cameraModeActive ? "false" : "true");

  if (cameraModeActive) {
    imageLayer.style.display = "flex";
    const frozen = data.camera_shot === "pending" || data.camera_shot === "saved";
    const previewError = data.camera_preview_error || "";
    cameraPreviewError.textContent = previewError;
    cameraPreviewError.hidden = !previewError;
    cameraShutterBtn.disabled = frozen || Boolean(previewError);
    cameraRotateBtn.hidden = cameraShutterBtn.disabled || !Number.isInteger(data.camera_rotation);
    if (previewError) {
      stopCameraFeed();
      imageDisplay.classList.remove("frame-ready");
    } else if (frozen) {
      stopCameraFeed();
      if (data.camera_shot === "saved") {
        const still = "/camera?still=1&photo=" + encodeURIComponent(data.capture_image_path);
        if (imageDisplay.getAttribute("src") !== still) imageDisplay.src = still;
      }
    } else {
      startCameraFeed();
    }
    return;
  }

  cameraShutterBtn.disabled = false;
  cameraRotateBtn.classList.remove("rotation-error");
  focusRing.classList.remove("visible");
  stopCameraFeed();
  if (data.image && data.image_revision !== lastImageRevision) {
    lastImageRevision = data.image_revision;
    imageDisplay.src = `/image?rev=${lastImageRevision}`;
    imageLayer.style.display = "flex";
  } else if (!data.image) {
    imageLayer.style.display = "none";
  }
}

function startCameraFeed() {
  if (cameraTimer) return;
  lastImageRevision = -1;
  imageDisplay.classList.remove("frame-ready");
  const refresh = () => {
    imageDisplay.src = `/camera?ts=${Date.now()}`;
  };
  refresh();
  cameraTimer = setInterval(() => {
    if (imageDisplay.complete) refresh();
  }, 100);
}

imageDisplay.addEventListener("load", () => {
  if (cameraModeActive) imageDisplay.classList.add("frame-ready");
});
imageDisplay.addEventListener("error", () => imageDisplay.classList.remove("frame-ready"));

function stopCameraFeed() {
  if (!cameraTimer) return;
  clearInterval(cameraTimer);
  cameraTimer = null;
}

function connectWebSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const url = `${protocol}://${window.location.host}/ws`;
  ws = new WebSocket(url);

  ws.addEventListener("open", () => {
    if (isAppKiosk) {
      window.whisplayStudio?.connected();
      return;
    }
    lastChatActive = undefined;
    syncChatActive();
    // Request current volume when connected
    sendJson({ type: "get_volume" });
    sendJson({ type: "get_auto_listening" });
    sendJson({ type: "get_conversations" });
    sendJson({ type: "get_ui_mode" });
    window.whisplayStudio?.connected();
  });

  ws.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type?.startsWith("studio_")) {
      window.whisplayStudio?.receive(message);
    } else if (isAppKiosk) {
      return;
    } else if (message.type === "state") {
      applyState(message.payload);
    } else if (message.type === "volume") {
      // Volume response from server
      const pct = Math.round(message.percent || 0);
      volumeSlider.value = pct;
      volumeValue.textContent = `${pct}%`;
    } else if (message.type === "ui_mode") {
      document.getElementById("interfaceMode").textContent = message.mode === "lvgl" ? "LVGL" : "Web";
    } else if (message.type === "conversations") {
      const selectionRequested = conversationPending;
      conversationPending = false;
      updateConversationList(message.conversations);
      showConversationError(message.error);
      if (message.conversations) {
        setTranscript(message.conversations.activeId, message.messages);
      } else {
        setTranscript(undefined, undefined);
      }
      if (selectionRequested && !message.error && conversationOverlay.classList.contains("open")) closeConversations();
    } else if (message.type === "conversation_metadata") {
      updateConversationList(message.conversations);
    } else if (message.type === "conversation_message" && message.id === transcriptId) {
      const follow = isNearTextBottom(textViewport);
      appendBubble(message.message);
      updateChatStatus();
      if (follow && !chatMessages.hidden) jumpTextToBottom(textViewport);
    } else if (message.type === "camera_rotation_error") {
      cameraRotateBtn.classList.add("rotation-error");
    } else if (message.type === "auto_listening") {
      autoListeningToggle.setAttribute("aria-checked", String(message.enabled === true));
      autoListeningToggle.disabled = false;
      autoListeningError.textContent = message.error || "";
      autoListeningError.hidden = !message.error;
      recordBtn.setAttribute("aria-label", message.enabled ? "Toggle listening" : "Hold to talk");
    } else if (message.type === "exit_app_ack") {
      exitConfirmBtn.textContent = "Exiting…";
    } else if (message.type === "start_record") {
      startWebAudioRecording(message.voiceActivity);
    } else if (message.type === "stop_record") {
      stopWebAudioRecording();
    } else if (message.type === "play_audio") {
      playWebAudio(message.data, message.playId);
    } else if (message.type === "stop_audio") {
      stopWebAudio();
    } else if (message.type === "start_camera_stream") {
      startWebCameraStream();
    } else if (message.type === "stop_camera_stream") {
      stopWebCameraStream();
    } else if (message.type === "capture_photo") {
      sendWebCameraCapture();
    }
  });

  ws.addEventListener("close", () => {
    updateCommandTerminal();
    setPressed(false);
    window.whisplayStudio?.disconnected();
    conversationIdle = false;
    conversationPending = false;
    updateConversationControls();
    autoListeningToggle.disabled = true;
    stopCameraFeed();
    reconnectTimer = setTimeout(connectWebSocket, 1000);
  });

  ws.addEventListener("error", () => {
    ws.close();
  });
}

function sendJson(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function sendButton(action) {
  sendJson({ type: "button", action });
}

function isChatActive() {
  return !isAppKiosk && hatPlusShell.dataset.tab !== "apps" && !cameraModeActive &&
    !menuOverlay.classList.contains("open") && !conversationOverlay.classList.contains("open");
}

function syncChatActive() {
  const active = isChatActive();
  if (active === lastChatActive || ws?.readyState !== WebSocket.OPEN) return;
  lastChatActive = active;
  if (!active) setPressed(false);
  sendJson({ type: "studio_chat_active", active });
}

// ── Camera controls ─────────────────────────────────────────────────────────
cameraEntryBtn.addEventListener("click", () => {
  sendJson({ type: "camera_open" });
});

cameraRotateBtn.addEventListener("click", () => {
  cameraRotateBtn.classList.remove("rotation-error");
  sendJson({ type: "camera_rotate" });
});

cameraBackBtn.addEventListener("click", () => {
  sendJson({ type: "camera_back" });
});

cameraShutterBtn.addEventListener("click", () => {
  if (!cameraModeActive || cameraShutterBtn.disabled) return;
  cameraShutterBtn.disabled = true;
  stopCameraFeed();
  sendJson({ type: "camera_shutter" });
});

function cameraFocusCoordinates(event) {
  const rect = imageDisplay.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;

  // Convert the tap back to the unrotated preview before excluding the letterbox margins.
  const left = event.clientX - rect.left;
  const top = event.clientY - rect.top;
  let x = left;
  let y = top;
  let { width, height } = rect;
  switch (document.body.dataset.rotation) {
    case "90":
      [x, y] = [top, width - left];
      [width, height] = [height, width];
      break;
    case "180":
      [x, y] = [width - left, height - top];
      break;
    case "270":
      [x, y] = [height - top, left];
      [width, height] = [height, width];
      break;
  }

  const { naturalWidth, naturalHeight } = imageDisplay;
  if (!naturalWidth || !naturalHeight) return null;
  const scale = Math.min(width / naturalWidth, height / naturalHeight);
  const renderedWidth = naturalWidth * scale;
  const renderedHeight = naturalHeight * scale;
  const frameX = (x - (width - renderedWidth) / 2) / renderedWidth;
  const frameY = (y - (height - renderedHeight) / 2) / renderedHeight;
  if (frameX < 0 || frameX > 1 || frameY < 0 || frameY > 1) return null;
  return {
    x: frameX,
    y: frameY,
    ringX: x,
    ringY: y,
  };
}

function showFocusRing(x, y) {
  focusRing.style.left = `${x}px`;
  focusRing.style.top = `${y}px`;
  focusRing.classList.remove("visible");
  // Restart the focus animation even when tapping the same point twice.
  void focusRing.offsetWidth;
  focusRing.classList.add("visible");
}

imageDisplay.addEventListener("pointerdown", (event) => {
  if (!cameraModeActive) return;
  focusPointerStart = { x: event.clientX, y: event.clientY };
});

imageDisplay.addEventListener("pointerup", (event) => {
  if (!cameraModeActive || cameraShutterBtn.disabled || !focusPointerStart) return;
  const movement = Math.hypot(
    event.clientX - focusPointerStart.x,
    event.clientY - focusPointerStart.y,
  );
  focusPointerStart = null;
  if (movement > 16) return;
  const focus = cameraFocusCoordinates(event);
  if (!focus) return;
  showFocusRing(focus.ringX, focus.ringY);
  sendJson({ type: "camera_focus", x: focus.x, y: focus.y });
});

imageDisplay.addEventListener("pointercancel", () => {
  focusPointerStart = null;
});

// ── Button press-and-hold ───────────────────────────────────────────────────
function setPressed(value) {
  isPressed = value;
  recordBtn.classList.toggle("pressed", value);
}

const press = () => {
  if (!isChatActive() || isPressed || ws?.readyState !== WebSocket.OPEN) return;
  setPressed(true);
  sendButton("press");
};

const release = () => {
  if (!isPressed) return;
  setPressed(false);
  sendButton("release");
};

recordBtn.addEventListener("mousedown", (e) => { e.preventDefault(); press(); });
recordBtn.addEventListener("mouseup", release);
recordBtn.addEventListener("mouseleave", release);
window.addEventListener("mouseup", release);
recordBtn.addEventListener("touchstart", (e) => { e.preventDefault(); press(); });
recordBtn.addEventListener("touchend", (e) => { e.preventDefault(); release(); });
window.addEventListener("touchend", release);
window.addEventListener("touchcancel", release);

// ── Menu ────────────────────────────────────────────────────────────────────
function openMenu() {
  menuOverlay.setAttribute("aria-hidden", "false");
  menuOverlay.classList.add("open");
  syncChatActive();
  sendJson({ type: "get_volume" });
}

function closeMenu() {
  menuOverlay.classList.remove("open");
  menuOverlay.setAttribute("aria-hidden", "true");
  syncChatActive();
  hideExitConfirmation();
}

function showExitConfirmation() {
  exitAppBtn.hidden = true;
  exitConfirm.classList.add("visible");
  exitConfirm.setAttribute("aria-hidden", "false");
}

function hideExitConfirmation() {
  exitAppBtn.hidden = false;
  exitConfirm.classList.remove("visible");
  exitConfirm.setAttribute("aria-hidden", "true");
  exitConfirmBtn.disabled = false;
  exitCancelBtn.disabled = false;
  exitConfirmBtn.textContent = "Exit";
}

menuBtn.addEventListener("click", openMenu);

menuClose.addEventListener("click", closeMenu);

autoListeningToggle.addEventListener("click", () => {
  const enabled = autoListeningToggle.getAttribute("aria-checked") !== "true";
  autoListeningToggle.disabled = true;
  autoListeningError.hidden = true;
  sendJson({ type: "set_auto_listening", enabled });
});

function openConversations() {
  conversationOverlay.inert = false;
  conversationOverlay.setAttribute("aria-hidden", "false");
  conversationOverlay.classList.add("open");
  syncChatActive();
  conversationBtn.setAttribute("aria-expanded", "true");
  conversationClose.focus({ preventScroll: true });
  const selected = conversationList.querySelector("[aria-current='true']");
  if (selected) {
    const listTop = conversationList.scrollTop;
    if (selected.offsetTop < listTop) conversationList.scrollTop = selected.offsetTop;
    else if (selected.offsetTop + selected.offsetHeight > listTop + conversationList.clientHeight) {
      conversationList.scrollTop = selected.offsetTop + selected.offsetHeight - conversationList.clientHeight;
    }
  }
}

function closeConversations() {
  conversationBtn.setAttribute("aria-expanded", "false");
  (conversations ? conversationBtn : menuBtn).focus({ preventScroll: true });
  conversationOverlay.classList.remove("open");
  conversationOverlay.inert = true;
  conversationOverlay.setAttribute("aria-hidden", "true");
  syncChatActive();
}

conversationBtn.addEventListener("click", openConversations);
conversationClose.addEventListener("click", closeConversations);
conversationOverlay.addEventListener("click", (event) => {
  if (event.target === conversationOverlay) closeConversations();
});
conversationOverlay.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeConversations();
  } else if (event.key === "Tab") {
    const buttons = [...conversationOverlay.querySelectorAll("button:not(:disabled)")];
    const first = buttons[0];
    const last = buttons.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }
});

function updateConversationControls() {
  const unavailable = !conversationIdle || conversationPending;
  for (const row of conversationList.querySelectorAll("button")) {
    row.disabled = unavailable;
  }
  newConversationBtn.disabled = unavailable || !conversations?.canCreate;
}

function changeConversation(action, id) {
  if (!conversations || !conversationIdle || conversationPending || ws?.readyState !== WebSocket.OPEN) return;
  conversationPending = true;
  conversationError.hidden = true;
  updateConversationControls();
  sendJson({ type: "change_conversation", action, id });
}

conversationList.addEventListener("click", (event) => {
  const row = event.target.closest("button[data-id]");
  if (row) changeConversation("select", row.dataset.id);
});
newConversationBtn.addEventListener("click", () => changeConversation("create"));

function updateConversationList(next) {
  const keyboardId = conversationList.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
  const previousScroll = conversationList.scrollTop;
  conversations = next;
  if (!conversations && conversationOverlay.classList.contains("open")) closeConversations();
  conversationBtn.hidden = !conversations;

  const rows = (conversations?.entries ?? []).slice().reverse().map(entry => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.id = entry.id;
    if (entry.id === conversations.activeId) button.setAttribute("aria-current", "true");
    const title = document.createElement("span");
    title.className = "conversation-row-title";
    title.textContent = entry.title;
    button.append(title);
    const date = conversationTime(entry.createdAt);
    if (date) {
      const timestamp = document.createElement("time");
      timestamp.className = "conversation-row-time";
      timestamp.dateTime = new Date(entry.createdAt).toISOString();
      timestamp.textContent = date;
      button.append(timestamp);
    }
    item.append(button);
    return item;
  });
  conversationList.replaceChildren(...rows);
  updateConversationControls();
  conversationList.scrollTop = previousScroll;
  rows.map(row => row.firstElementChild)
    .find(button => button.dataset.id === keyboardId)?.focus({ preventScroll: true });
}

function showConversationError(error) {
  conversationError.textContent = error || "";
  conversationError.hidden = !error;
}

function appendBubble(message) {
  if (!message.text?.trim()) return;
  let bubble = bubbleNodes.get(message.key);
  if (!bubble) {
    bubble = document.createElement("div");
    bubble.className = message.role === "user" ? "chat-bubble user-bubble" : "chat-bubble assistant-bubble";
    bubbleNodes.set(message.key, bubble);
    chatMessages.append(bubble);
  }
  renderInlineText(bubble, message.text);
}

function setTranscript(id, messages) {
  const changed = transcriptId !== id;
  transcriptId = id;
  hasTranscript = Array.isArray(messages);
  const follow = changed || isNearTextBottom(textViewport);
  const previousScroll = textViewport.scrollTop;
  bubbleNodes.clear();
  chatMessages.replaceChildren();
  if (hasTranscript) messages.forEach(appendBubble);
  updateChatStatus();
  if (!chatMessages.hidden) {
    if (follow) jumpTextToBottom(textViewport);
    else textViewport.scrollTop = previousScroll;
  }
}

function updateChatStatus() {
  const status = latestDisplayState?.status?.toLowerCase() || "";
  const show = !hasTranscript || (!bubbleNodes.size && status === "idle") ||
    status === "listening" || status === "recognizing" || status === "error";
  const text = show ? latestDisplayState?.text || "" : "";
  if (text !== lastChatStatusText) {
    renderInlineText(chatStatus, text);
    lastChatStatusText = text;
  }
  chatStatus.hidden = chatMessages.hidden || !text;
}

const displayModeKey = "whisplay-hat-plus.display-mode";

function applyDisplayMode(mode) {
  const classic = mode === "classic";
  chatMessages.hidden = classic;
  textContent.hidden = !classic;
  displayModeSetting.querySelector(`input[value="${classic ? "classic" : "bubbles"}"]`).checked = true;
  updateChatStatus();
  jumpTextToBottom(textViewport);
}

try {
  applyDisplayMode(localStorage.getItem(displayModeKey));
} catch {
  applyDisplayMode("bubbles");
}

displayModeSetting.addEventListener("change", (event) => {
  const mode = event.target.value;
  applyDisplayMode(mode);
  try { localStorage.setItem(displayModeKey, mode); } catch { /* current view remains selected */ }
});

const rotationStorageKey = "whisplay-hat-plus.screen-rotation";

function applyScreenRotation(value) {
  const option = rotationOptions.find((input) => input.value === value) || rotationOptions[0];
  option.checked = true;
  document.body.dataset.rotation = option.value;
}

try {
  applyScreenRotation(isAppKiosk ? "0" : localStorage.getItem(rotationStorageKey));
} catch (error) {
  console.warn("[HatPlusDisplay] Failed to load screen rotation:", error);
  applyScreenRotation("0");
}

rotationSetting.addEventListener("change", (event) => {
  const value = event.target.value;
  try {
    localStorage.setItem(rotationStorageKey, value);
    applyScreenRotation(value);
    rotationError.hidden = true;
  } catch (error) {
    console.warn("[HatPlusDisplay] Failed to save screen rotation:", error);
    applyScreenRotation(document.body.dataset.rotation);
    rotationError.textContent = "Unable to save screen rotation.";
    rotationError.hidden = false;
  }
});

function scrollGestureAxis(angle) {
  return {
    axis: angle === "90" || angle === "270" ? "clientX" : "clientY",
    direction: angle === "90" || angle === "180" ? 1 : -1,
  };
}

// Handle both native touch and touchscreens that report their input as a mouse.
function enablePointerScrolling(viewport, onDrag = () => {}, nativeTouch = false) {
  let drag;
  let suppressClick = false;

  viewport.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    suppressClick = false;
    if (event.target.closest("input, textarea, select") || viewport.scrollHeight <= viewport.clientHeight) return;
    const rotation = document.body.dataset.rotation;
    if (nativeTouch && event.pointerType === "touch" && (!rotation || rotation === "0")) return;
    const { axis, direction } = scrollGestureAxis(rotation);
    const crossAxis = axis === "clientX" ? "clientY" : "clientX";
    drag = { id: event.pointerId, axis, direction, last: event[axis], crossAxis, crossStart: event[crossAxis], moved: false };
  });

  viewport.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const offset = event[drag.axis] - drag.last;
    if (!drag.moved) {
      if (Math.abs(offset) < 8 || Math.abs(offset) < Math.abs(event[drag.crossAxis] - drag.crossStart)) return;
      drag.moved = true;
      suppressClick = true;
      viewport.setPointerCapture(event.pointerId);
      onDrag(true);
    }
    drag.last = event[drag.axis];
    viewport.scrollTop += offset * drag.direction;
  });

  const stop = (event) => {
    if (drag?.id !== event.pointerId) return;
    if (drag.moved) onDrag(false);
    drag = undefined;
  };
  viewport.addEventListener("pointerup", stop);
  viewport.addEventListener("pointercancel", stop);
  viewport.addEventListener("pointerleave", (event) => {
    if (!drag?.moved) stop(event);
  });
  viewport.addEventListener("lostpointercapture", (event) => {
    if (event.target === viewport) stop(event);
  });
  viewport.addEventListener("click", (event) => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true });
  return stop;
}

enablePointerScrolling(textViewport, dragging => { conversationDragging = dragging; });
enablePointerScrolling(menuOverlay.querySelector(".menu-panel"));

// Scroll along the rotated UI's vertical axis on the touchscreen.
const rotatedViewportSelector = "#conversationOverlay .menu-panel, .conversation-list";
for (const viewport of document.querySelectorAll(rotatedViewportSelector)) {
  let scrollToTouch = null;
  viewport.addEventListener("touchstart", (event) => {
    scrollToTouch = null;
    const angle = document.body.dataset.rotation;
    if (angle === "0" || event.touches.length !== 1 ||
        event.target === volumeSlider || event.target.closest(rotatedViewportSelector) !== viewport ||
        viewport.scrollHeight <= viewport.clientHeight) return;

    const { axis, direction } = scrollGestureAxis(angle);
    let last = event.touches[0][axis];
    let dragging = false;
    scrollToTouch = (touch) => {
      const next = touch[axis];
      const delta = next - last;
      if (!dragging && Math.abs(delta) < 8) return false;
      dragging = true;
      viewport.scrollTop += delta * direction;
      last = next;
      return true;
    };
  }, { passive: true });
  viewport.addEventListener("touchmove", (event) => {
    if (event.touches.length === 1 && scrollToTouch?.(event.touches[0])) {
      event.preventDefault();
    }
  }, { passive: false });
  viewport.addEventListener("touchend", () => { scrollToTouch = null; });
  viewport.addEventListener("touchcancel", () => { scrollToTouch = null; });
}

exitAppBtn.addEventListener("click", showExitConfirmation);
exitCancelBtn.addEventListener("click", hideExitConfirmation);
exitConfirmBtn.addEventListener("click", () => {
  exitConfirmBtn.disabled = true;
  exitCancelBtn.disabled = true;
  exitConfirmBtn.textContent = "Exiting…";
  sendJson({ type: "exit_app" });
});

menuOverlay.addEventListener("click", (e) => {
  if (e.target === menuOverlay) {
    closeMenu();
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menuOverlay.classList.contains("open")) {
    closeMenu();
  }
});

// Volume slider
let volumeDebounce = null;
volumeSlider.addEventListener("input", () => {
  const pct = parseInt(volumeSlider.value, 10);
  volumeValue.textContent = `${pct}%`;
  clearTimeout(volumeDebounce);
  volumeDebounce = setTimeout(() => {
    sendJson({ type: "set_volume", percent: pct });
  }, 100);
});

function setVolumeFromRotatedTouch(event) {
  const { rotation } = document.body.dataset;
  if (rotation === "0" || event.touches.length !== 1) return;

  event.preventDefault();
  const { clientX, clientY } = event.touches[0];
  const rect = volumeSlider.getBoundingClientRect();
  let progress;
  if (rotation === "180") {
    progress = (rect.right - clientX) / rect.width;
  } else if (rotation === "270") {
    progress = (rect.bottom - clientY) / rect.height;
  } else {
    progress = (clientY - rect.top) / rect.height;
  }
  volumeSlider.valueAsNumber = Math.round(progress * 100);
  volumeSlider.dispatchEvent(new Event("input"));
}

volumeSlider.addEventListener("touchstart", setVolumeFromRotatedTouch, { passive: false });
volumeSlider.addEventListener("touchmove", setVolumeFromRotatedTouch, { passive: false });

// ── Start ───────────────────────────────────────────────────────────────────
if (isAppKiosk && document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", connectWebSocket, { once: true });
} else {
  connectWebSocket();
}

// ── Web Audio Recording ─────────────────────────────────────────────────────
const FRAME_AUDIO = 0x01;
const FRAME_CAM_LIVE = 0x02;
const FRAME_CAM_CAPTURE = 0x03;

let mediaRecorder = null;
let audioStream = null;
let audioStartInProgress = false;
let stopRequestedBeforeStart = false;

async function startWebAudioRecording(voiceActivity) {
  if (audioStartInProgress || (mediaRecorder && mediaRecorder.state !== "inactive")) return;
  stopRequestedBeforeStart = false;
  audioStartInProgress = true;
  try {
    audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (stopRequestedBeforeStart) {
      audioStream.getTracks().forEach((track) => track.stop());
      audioStream = null;
      sendJson({ type: "record_complete" });
      return;
    }
    const preferredMimes = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"];
    const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "";
    mediaRecorder = new MediaRecorder(audioStream, mimeType ? { mimeType } : {});
    const pendingChunks = new Set();
    mediaRecorder.ondataavailable = (event) => {
      if (!event.data?.size || !ws || ws.readyState !== WebSocket.OPEN) return;
      const send = event.data.arrayBuffer().then((buf) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const payload = new Uint8Array(1 + buf.byteLength);
        payload[0] = FRAME_AUDIO;
        payload.set(new Uint8Array(buf), 1);
        ws.send(payload);
      });
      pendingChunks.add(send);
      void send.then(() => pendingChunks.delete(send), () => pendingChunks.delete(send));
    };
    let stopSpeechMonitor = () => {};
    mediaRecorder.onstop = () => {
      stopSpeechMonitor();
      audioStream.getTracks().forEach((track) => track.stop());
      audioStream = null;
      mediaRecorder = null;
      void Promise.allSettled(pendingChunks).then(() => sendJson({ type: "record_complete" }));
    };
    mediaRecorder.start(500);
    stopSpeechMonitor = window.watchForSpeechEnd(audioStream, voiceActivity, stopWebAudioRecording);
  } catch (error) {
    console.error("[WebAudio] getUserMedia failed:", error);
    audioStream?.getTracks().forEach((track) => track.stop());
    audioStream = null;
    mediaRecorder = null;
    sendJson({ type: "record_complete" });
  } finally {
    audioStartInProgress = false;
  }
}

function stopWebAudioRecording() {
  stopRequestedBeforeStart = true;
  if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
}

// ── Web Audio Playback ──────────────────────────────────────────────────────
let audioCtx = null;
let currentAudioSource = null;

function ensureAudioContext() {
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

let audioPlaybackGeneration = 0;

async function playWebAudio(base64Data, playId) {
  stopWebAudio();
  const generation = audioPlaybackGeneration;
  const complete = () => {
    if (generation !== audioPlaybackGeneration) return;
    currentAudioSource = null;
    sendJson({ type: "play_complete", playId });
  };
  try {
    const ctx = ensureAudioContext();
    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const decoded = await ctx.decodeAudioData(bytes.buffer);
    if (generation !== audioPlaybackGeneration) return;
    currentAudioSource = ctx.createBufferSource();
    currentAudioSource.buffer = decoded;
    currentAudioSource.connect(ctx.destination);
    currentAudioSource.onended = complete;
    currentAudioSource.start(0);
  } catch (e) {
    if (generation !== audioPlaybackGeneration) return;
    console.error("[WebAudio] Playback failed:", e);
    complete();
  }
}

function stopWebAudio() {
  audioPlaybackGeneration += 1;
  if (currentAudioSource) {
    currentAudioSource.onended = null;
    try { currentAudioSource.stop(); } catch {}
    currentAudioSource = null;
  }
}

// ── Web Camera ──────────────────────────────────────────────────────────────
let webCamStream = null;
let webCamVideo = null;
let webCamCanvas = null;
let webCamSendTimer = null;

async function startWebCameraStream() {
  if (webCamStream) return;
  try {
    webCamStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 640 }, height: { ideal: 480 } },
    });
    if (!webCamVideo) {
      webCamVideo = document.createElement("video");
      webCamVideo.autoplay = true;
      webCamVideo.muted = true;
      webCamVideo.playsInline = true;
      webCamCanvas = document.createElement("canvas");
    }
    webCamVideo.srcObject = webCamStream;
    await webCamVideo.play().catch(() => {});
    webCamSendTimer = setInterval(() => sendWebCameraFrameInternal(false), 200);
  } catch (e) {
    console.error("[WebCamera] getUserMedia (video) failed:", e);
    webCamStream = null;
  }
}

function stopWebCameraStream() {
  if (webCamSendTimer) { clearInterval(webCamSendTimer); webCamSendTimer = null; }
  if (webCamStream) { webCamStream.getTracks().forEach((t) => t.stop()); webCamStream = null; }
}

function sendWebCameraCapture() {
  sendWebCameraFrameInternal(true);
}

function sendWebCameraFrameInternal(isCapture) {
  if (!webCamVideo || !webCamCanvas || !ws || ws.readyState !== WebSocket.OPEN) return;
  const w = webCamVideo.videoWidth || 640;
  const h = webCamVideo.videoHeight || 480;
  webCamCanvas.width = w;
  webCamCanvas.height = h;
  const ctx2d = webCamCanvas.getContext("2d");
  ctx2d.drawImage(webCamVideo, 0, 0, w, h);
  const quality = isCapture ? 0.95 : 0.75;
  webCamCanvas.toBlob(
    (blob) => {
      if (!blob || !ws || ws.readyState !== WebSocket.OPEN) return;
      blob.arrayBuffer().then((buf) => {
        const prefixByte = isCapture ? FRAME_CAM_CAPTURE : FRAME_CAM_LIVE;
        const payload = new Uint8Array(1 + buf.byteLength);
        payload[0] = prefixByte;
        payload.set(new Uint8Array(buf), 1);
        ws.send(payload);
      });
    },
    "image/jpeg",
    quality,
  );
}
