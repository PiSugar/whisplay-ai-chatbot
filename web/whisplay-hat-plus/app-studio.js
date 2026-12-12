(() => {
  const byId = id => document.getElementById(id);
  const shell = byId("hatPlusShell");
  const viewport = byId("mainViewport");
  const pages = byId("mainPages");
  const tabs = byId("mainTabs");
  const tabButtons = { chat: byId("chatTab"), apps: byId("appsTab") };
  const page = byId("studioPage");
  const appsTitle = byId("appsHeaderTitle");
  const modelInfo = byId("studioModel");
  const add = byId("studioAdd");
  const grid = byId("studioApps");
  const empty = byId("studioEmpty");
  const dialog = byId("studioDialog");
  const title = byId("studioTitleControl");
  const titleText = byId("studioTitleText");
  const titleIcon = byId("studioTitleIcon");
  const conversation = byId("studioConversation");
  const settings = byId("studioAppSettings");
  const settingsButton = byId("studioSettingsButton");
  const settingsBack = byId("studioSettingsBack");
  const nameField = byId("studioName");
  const iconSymbol = byId("studioIconSymbol");
  const iconColor = byId("studioIconColor");
  const iconPreview = byId("studioIconPreview");
  const saveSettings = byId("studioSaveSettings");
  const settingsError = byId("studioSettingsError");
  const deleteArea = byId("studioDeleteArea");
  const deleteButton = byId("studioDelete");
  const deleteConfirm = byId("studioDeleteConfirm");
  const deleteCancel = byId("studioDeleteCancel");
  const deleteAccept = byId("studioDeleteAccept");
  const messages = byId("studioMessages");
  const status = byId("studioStatus");
  const cancelBuild = byId("studioCancelBuild");
  const retry = byId("studioRetry");
  const voice = byId("studioVoice");
  const input = byId("studioInput");
  const send = byId("studioSend");
  const keyboard = byId("studioKeyboard");
  const keyboardToggles = new Map([
    [input, byId("studioInputKeyboard")],
    [nameField, byId("studioNameKeyboard")],
  ]);
  const letterRows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const symbolRows = ["1234567890", "@#$%&-+()", ".,!?:;/"];
  let keyboardField;
  let keyboardMode = "letters";
  const runtime = byId("studioRuntime");
  const frame = byId("studioFrame");
  const exitEdge = byId("studioExitEdge");
  const exitMask = byId("studioExitMask");
  const exitButton = byId("studioExit");
  let exitSwipe;
  let exitTap;
  let connected = false;
  let available = false;
  let localStudio = false;
  let apps = [];
  let sessionId;
  let creating = false;
  let restoreDraftSession = false;
  let session;
  let visibleBuildStart;
  let followLatest = true;
  let typingReply;
  let typingFrame;
  let pending = false;
  let progress;
  let cancelingBuild;
  let voiceState = "idle";
  let error = "";
  let returnFocus;
  let runningAppId;
  let runningAppRevision;
  let runtimeSession;
  const runtimeError = byId("studioRuntimeError");
  let iconChoices;
  let draftSettings;
  let settingsPending = false;
  let titlePress;
  const progressLabels = {
    transcribing: "Transcribing voice request",
    preparing: "Preparing request",
    reviewing: "Reading existing index.html",
    generating: "Thinking through the request",
    diagnostics: "Checking device information",
    refining: "Continuing with device information",
    recovering: "Retrying with a complete app package",
    reading_response: "Reading the model response",
    creating_file: "Creating app files",
    editing_file: "Editing app files",
    naming: "Naming the app",
    validating: "Validating index.html",
    publishing: "Publishing the app",
    saving_reply: "Saving the reply",
  };
  const defaultIcon = { symbol: "initial", color: "teal" };
  const pickers = [iconSymbol, iconColor];
  let cancelTilePress;

  function closeKeyboard() {
    if (!keyboardField) return;
    keyboardField.removeAttribute("inputmode");
    keyboardToggles.get(keyboardField).setAttribute("aria-expanded", "false");
    keyboardField = undefined;
    keyboard.hidden = true;
  }

  function renderKeyboard() {
    const symbols = keyboardMode === "symbols";
    const shifted = keyboardMode === "shift";
    const rows = (symbols ? symbolRows : letterRows).map(row =>
      [...(shifted ? row.toUpperCase() : row)].map(key => [key, key]));
    if (!symbols) rows[2].unshift(["shift", "⇧", "Shift"]);
    rows[2].push(["backspace", "⌫", "Backspace"]);
    rows.push([["mode", symbols ? "ABC" : "123", symbols ? "Letters" : "Numbers and symbols"],
      ["space", "Space"], ...(keyboardField === input ? [["newline", "↵", "New line"]] : []), ["done", "Done"]]);
    keyboard.replaceChildren(...rows.map(keys => {
      const row = document.createElement("div");
      row.className = "studio-keyboard-row";
      for (const [key, label, description] of keys) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.key = key;
        button.textContent = label;
        if (description) button.setAttribute("aria-label", description);
        if (key === "shift") button.setAttribute("aria-pressed", String(shifted));
        row.append(button);
      }
      return row;
    }));
  }

  function openKeyboard(field) {
    if (field.disabled || keyboardField === field) return;
    closeKeyboard();
    keyboardField = field;
    keyboardMode = "letters";
    field.inputMode = "none";
    keyboardToggles.get(field).setAttribute("aria-expanded", "true");
    renderKeyboard();
    keyboard.hidden = false;
    if (field === nameField) settings.scrollTop = 0;
    field.focus({ preventScroll: true });
  }

  for (const [field, toggle] of keyboardToggles) {
    field.addEventListener("pointerdown", event => {
      if (event.pointerType === "touch" && !field.disabled) field.inputMode = "none";
    });
    field.addEventListener("click", event => {
      if (event.pointerType === "touch" || field.inputMode === "none") openKeyboard(field);
    });
    field.addEventListener("pointercancel", () => {
      if (keyboardField !== field) field.removeAttribute("inputmode");
    });
    toggle.addEventListener("click", () => {
      if (keyboardField === field) closeKeyboard();
      else openKeyboard(field);
    });
  }

  keyboard.addEventListener("pointerdown", event => event.preventDefault());
  keyboard.addEventListener("click", event => {
    const key = event.target.closest("button")?.dataset.key;
    const field = keyboardField;
    if (!key || !field || field.disabled) return;
    field.focus({ preventScroll: true });
    if (key === "done") {
      keyboardToggles.get(field).focus({ preventScroll: true });
      closeKeyboard();
      return;
    }
    if (key === "shift" || key === "mode") {
      keyboardMode = key === "shift" && keyboardMode === "letters" ? "shift" :
        key === "mode" && keyboardMode !== "symbols" ? "symbols" : "letters";
      renderKeyboard();
      return;
    }
    let start = field.selectionStart;
    const end = field.selectionEnd;
    const deleting = key === "backspace";
    if (deleting && start === end && start > 0) {
      start -= ([...field.value.slice(0, start)].at(-1) || "").length;
    }
    const text = deleting ? "" : key === "space" ? " " : key === "newline" ? "\n" : key;
    if ((start === end && !text) || field.value.length - (end - start) + text.length > field.maxLength) return;
    field.setRangeText(text, start, end, "end");
    field.dispatchEvent(new InputEvent("input", { bubbles: true, data: deleting ? null : text,
      inputType: deleting ? "deleteContentBackward" : key === "newline" ? "insertLineBreak" : "insertText" }));
    if (!deleting && keyboardMode === "shift") {
      keyboardMode = "letters";
      renderKeyboard();
    }
  });

  function selectTab(tab, focus = false) {
    const appsSelected = tab === "apps";
    const outgoingPage = appsSelected ? screen : page;
    const moveFocus = focus || outgoingPage.contains(document.activeElement);
    shell.dataset.tab = tab;
    syncChatActive();
    statusText.hidden = appsSelected;
    appsTitle.hidden = !appsSelected;
    screen.inert = appsSelected;
    page.inert = !appsSelected;
    for (const [name, button] of Object.entries(tabButtons)) {
      button.setAttribute("aria-selected", String(name === tab));
      button.tabIndex = name === tab ? 0 : -1;
    }
    if (moveFocus) tabButtons[tab].focus({ preventScroll: true });
  }

  function canSwitchTab() {
    return localStudio && !dialog.open && runtime.hidden && !screen.classList.contains("camera-active") &&
      !menuOverlay.classList.contains("open") && !conversationOverlay.classList.contains("open");
  }

  function openSession(id, create = false, trigger = add) {
    if (!connected || dialog.open) return;
    sessionId = id;
    creating = create;
    const colors = Object.keys(iconChoices?.colors ?? {});
    draftSettings = create ? {
      icon: { ...defaultIcon, color: colors[Math.floor(Math.random() * colors.length)] || defaultIcon.color },
    } : undefined;
    session = undefined;
    visibleBuildStart = create ? 0 : undefined;
    followLatest = true;
    progress = undefined;
    cancelingBuild = undefined;
    error = "";
    input.value = "";
    input.placeholder = "Describe your app…";
    messages.replaceChildren();
    const app = apps.find(app => app.id === id);
    setSessionTitle(create ? "New app" : app?.title || "App", app?.icon ?? draftSettings?.icon);
    returnFocus = trigger;
    dialog.showModal();
    byId("studioClose").focus({ preventScroll: true });
    showMessages();
    renderSession();
    if (!create) sendJson({ type: "studio_session", id });
  }

  function closeSession() {
    if (runtimeSession && runtime.hidden) exitApp(false);
    if (voiceState !== "idle") sendJson({ type: "studio_voice_cancel", id: sessionId });
    clearTitlePress();
    closeKeyboard();
    dialog.close();
    stopTypingReply();
    settingsPending = false;
    closeSettings(false);
    voiceState = "idle";
    pending = false;
    progress = undefined;
    cancelingBuild = undefined;
    sessionId = undefined;
    creating = false;
    draftSettings = undefined;
    session = undefined;
    (returnFocus?.isConnected ? returnFocus : add).focus({ preventScroll: true });
  }

  function drawIcon(element, name, icon = defaultIcon) {
    element.textContent = iconChoices?.symbols[icon.symbol]?.[1] || Array.from(name.trim())[0]?.toUpperCase() || "+";
    element.dataset.color = icon.color;
  }

  function setSessionTitle(name, icon) {
    titleText.textContent = name;
    drawIcon(titleIcon, name, icon);
  }

  function fillIconChoices(choices) {
    if (!choices || iconChoices) return;
    iconChoices = choices;
    for (const picker of pickers) {
      const entries = picker === iconSymbol ? choices.symbols : choices.colors;
      const summary = picker.querySelector("summary");
      const options = picker.querySelector(".studio-picker-options");
      for (const [key, entry] of Object.entries(entries)) {
        const option = document.createElement("button");
        const preview = document.createElement("span");
        const label = document.createElement("span");
        option.type = "button";
        option.dataset.value = key;
        preview.className = picker === iconSymbol ? "studio-card-icon" : "studio-card-icon studio-color-swatch";
        preview.setAttribute("aria-hidden", "true");
        label.textContent = Array.isArray(entry) ? entry[0] : entry;
        option.append(preview, label);
        option.addEventListener("click", () => {
          picker.dataset.value = key;
          picker.open = false;
          renderSettings();
          summary.focus({ preventScroll: true });
        });
        options.append(option);
      }
      summary.addEventListener("click", event => {
        if (summary.getAttribute("aria-disabled") === "true") event.preventDefault();
        else for (const other of pickers) if (other !== picker) other.open = false;
      });
    }
  }

  function renderAppearancePicker(picker, icon, locked) {
    const summary = picker.querySelector("summary");
    const symbolPicker = picker === iconSymbol;
    summary.setAttribute("aria-disabled", String(locked));
    summary.tabIndex = locked ? -1 : 0;
    if (locked) picker.open = false;
    for (const option of picker.querySelectorAll("button")) {
      const key = option.dataset.value;
      const preview = option.firstElementChild;
      const selected = key === picker.dataset.value;
      option.disabled = locked;
      option.setAttribute("aria-pressed", String(selected));
      if (symbolPicker) drawIcon(preview, nameField.value, { ...icon, symbol: key });
      else preview.dataset.color = key;
      if (selected) {
        summary.firstElementChild.textContent = preview.textContent;
        summary.firstElementChild.dataset.color = preview.dataset.color;
        summary.lastElementChild.textContent = option.lastElementChild.textContent;
      }
    }
  }

  function showSettings(focusName = false) {
    if (settingsButton.disabled || !settings.hidden) return;
    closeKeyboard();
    const info = creating ? draftSettings : session;
    nameField.value = info?.title || titleText.textContent;
    iconSymbol.dataset.value = (info?.icon || defaultIcon).symbol;
    iconColor.dataset.value = (info?.icon || defaultIcon).color;
    settings.hidden = false;
    settingsBack.hidden = false;
    settingsButton.hidden = true;
    conversation.hidden = true;
    settingsError.hidden = true;
    deleteButton.hidden = false;
    deleteConfirm.hidden = true;
    settings.scrollTop = 0;
    renderSettings();
    (focusName ? nameField : settingsBack).focus({ preventScroll: true });
  }

  function closeSettings(focus = true) {
    if (keyboardField === nameField) closeKeyboard();
    for (const picker of pickers) picker.open = false;
    settings.hidden = true;
    settingsBack.hidden = true;
    settingsButton.hidden = false;
    conversation.hidden = false;
    deleteConfirm.hidden = true;
    deleteButton.hidden = false;
    if (focus) settingsButton.focus({ preventScroll: true });
  }

  function renderSettings() {
    if (settings.hidden) return;
    const locked = !connected || settingsPending;
    nameField.disabled = locked;
    keyboardToggles.get(nameField).disabled = locked;
    if (locked && keyboardField === nameField) closeKeyboard();
    saveSettings.disabled = locked || !nameField.value.trim() || !deleteConfirm.hidden;
    deleteArea.hidden = !session;
    deleteButton.disabled = deleteAccept.disabled = locked;
    deleteCancel.disabled = settingsPending;
    const icon = { symbol: iconSymbol.dataset.value, color: iconColor.dataset.value };
    drawIcon(iconPreview, nameField.value, icon);
    for (const picker of pickers) renderAppearancePicker(picker, icon, locked);
  }

  function closeDeleteConfirm() {
    deleteConfirm.hidden = true;
    deleteButton.hidden = false;
    renderSettings();
    deleteButton.focus({ preventScroll: true });
  }

  function clearTitlePress() {
    clearTimeout(titlePress?.timer);
    titlePress = undefined;
  }

  function draftFields() {
    return {
      create: creating,
      title: draftSettings?.title === "New app" ? undefined : draftSettings?.title,
      icon: draftSettings?.icon,
    };
  }

  function launch(app, fromBuild) {
    if (!connected || runningAppId) return;
    runtimeError.hidden = true;
    if (fromBuild) runtimeSession = {
      scrollTop: messages.scrollTop, followLatest, buildRevision: fromBuild.dataset.runRevision,
    };
    runningAppId = app.id;
    runningAppRevision = app.revision;
    sendJson({ type: "studio_runtime_open", id: app.id });
  }

  function showRunningApp() {
    if (runtimeSession) {
      closeKeyboard();
      dialog.close();
    }
    runtime.hidden = false;
    shell.inert = true;
    frame.title = session?.id === runningAppId ? session.title :
      apps.find(app => app.id === runningAppId)?.title || "Generated app";
    frame.src = `/generated-app/${encodeURIComponent(runningAppId)}/${runningAppRevision}/index.html`;
    runtime.focus({ preventScroll: true });
  }

  if (isAppKiosk) {
    document.body.classList.add("studio-kiosk-app");
    shell.hidden = true;

  }

  function setExitMask(open) {
    exitTap = undefined;
    exitMask.hidden = !open;
    frame.inert = open;
    if (!runtime.hidden) (open ? exitButton : runtime).focus({ preventScroll: true });
  }

  function exitApp(restoreSession = true) {
    if (isAppKiosk) {
      if (runningAppId) sendJson({ type: "studio_browser_exit", id: runningAppId });
      return;
    }
    const target = runtimeSession;
    const appId = runningAppId;
    runtimeSession = undefined;
    runningAppId = undefined;
    sendJson({ type: "studio_runtime_close", id: appId });
    runtime.hidden = true;
    exitSwipe = undefined;
    setExitMask(false);
    shell.inert = false;
    frame.removeAttribute("src");
    selectTab("apps");
    if (restoreSession && target && sessionId === appId) {
      if (!dialog.open) dialog.showModal();
      followLatest = target.followLatest;
      showMessages();
      if (!followLatest) messages.scrollTop = target.scrollTop;
      const runButton = [...messages.querySelectorAll("[data-run-revision]")].find(node => node.dataset.runRevision === target.buildRevision);
      (runButton || byId("studioClose")).focus({ preventScroll: true });
      return;
    }
    const launchedTile = [...grid.children].find(node => node.dataset.id === appId);
    (launchedTile || tabButtons.apps).focus({ preventScroll: true });
  }

  window.addEventListener("message", event => {
    if (runtime.hidden || event.source !== frame.contentWindow || event.origin !== "null") return;
    if (isAppKiosk && event.data?.type === "whisplay_app_document_ready" &&
        event.data.path === frame.getAttribute("src")) {
      sendJson({ type: "studio_browser_ready", id: runningAppId });
    }
    if (event.data?.type === "whisplay_app_exit") exitApp();
    if (event.data?.type === "whisplay_app_system") sendJson({ type: "studio_system", id: runningAppId });
    if (event.data?.type === "whisplay_app_backend") {
      const { requestId, method, params } = event.data;
      try {
        if (JSON.stringify(params ?? null).length > 32_768) return;
        sendJson({ type: "studio_backend", id: runningAppId, requestId, method, params });
      } catch { /* The app must send JSON-compatible parameters. */ }
    }
    if (event.data?.type === "whisplay_app_hardware") {
      const { action, color, frequency, endFrequency, durationMs } = event.data;
      sendJson({ type: "studio_hardware", id: runningAppId, action, color, frequency, endFrequency, durationMs });
    }
    if (event.data?.type === "whisplay_app_status") {
      const battery = latestDisplayState?.pisugar_battery ?? null;
      frame.contentWindow.postMessage({
        type: "whisplay_app_status",
        battery,
        batteryLevel: battery?.level ?? latestDisplayState?.battery_level ?? null,
        networkConnected: latestDisplayState?.network_connected === true,
      }, "*");
    }
  });

  function renderList() {
    tabs.hidden = !localStudio;
    add.disabled = !connected || !available;
    empty.hidden = !!apps.length;
    empty.textContent = available
      ? "Tap + and describe the app you want to make."
      : "Set CODING_LLM_PROVIDER to create apps.";
    const focusedTile = grid.contains(document.activeElement) ? document.activeElement : undefined;
    cancelTilePress?.();
    const tiles = apps.map(app => {
      const button = document.createElement("button");
      button.dataset.id = app.id;
      button.type = "button";
      button.className = "studio-card";
      const icon = document.createElement("span");
      icon.className = "studio-card-icon";
      icon.setAttribute("aria-hidden", "true");
      drawIcon(icon, app.title, app.icon);
      const label = document.createElement("span");
      label.className = "studio-card-title";
      label.textContent = app.title;
      const hint = document.createElement("span");
      hint.className = "studio-card-hint";
      hint.textContent = app.busy ? "Building…" : app.revision ? "Hold to edit" : "Draft";
      button.append(icon, label, hint);
      button.addEventListener("click", () => {
        if (app.revision) launch(app);
        else openSession(app.id, false, button);
      });
      let press;
      const cancelPress = () => {
        clearTimeout(press?.timer);
        press = undefined;
        if (cancelTilePress === cancelPress) cancelTilePress = undefined;
      };
      button.addEventListener("pointerdown", event => {
        if (!event.isPrimary || event.button !== 0 || !connected) return;
        cancelTilePress?.();
        cancelTilePress = cancelPress;
        press = {
          x: event.clientX,
          y: event.clientY,
          timer: setTimeout(() => {
            cancelPress();
            openSession(app.id, false, button);
          }, 550),
        };
      });
      button.addEventListener("pointermove", event => {
        if (press && Math.hypot(press.x - event.clientX, press.y - event.clientY) > 9) cancelPress();
      });
      for (const event of ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"]) {
        button.addEventListener(event, cancelPress);
      }
      button.addEventListener("contextmenu", event => {
        event.preventDefault();
        if (app.revision) openSession(app.id, false, button);
      });
      button.addEventListener("keydown", event => {
        if (!app.revision || !(event.key === "F2" || (event.shiftKey && event.key === "Enter"))) return;
        event.preventDefault();
        openSession(app.id, false, button);
      });
      return button;
    });
    grid.replaceChildren(...tiles, add);
    if (focusedTile === add) add.focus({ preventScroll: true });
    else if (focusedTile) tiles.find(node => node.dataset.id === focusedTile.dataset.id)?.focus({ preventScroll: true });
  }

  function renderSession() {
    const busy = session?.busy || pending;
    const canSend = connected && available && (creating || session) && !busy;
    settingsButton.disabled = title.disabled = !connected || !iconChoices || (!creating && !session);
    renderSettings();
    voice.disabled = !canSend || voiceState === "starting" || voiceState === "transcribing";
    input.disabled = !canSend || voiceState !== "idle";
    keyboardToggles.get(input).disabled = input.disabled;
    if (input.disabled && keyboardField === input) closeKeyboard();
    send.disabled = input.disabled || !input.value.trim();
    const recording = voiceState === "recording";
    voice.classList.toggle("recording", recording);
    const label = recording ? "Stop recording and send" : "Record app request";
    voice.setAttribute("aria-label", label);
    voice.title = label;
    status.classList.toggle("studio-error", !!error);
    status.textContent = error || (!connected ? "Reconnecting…" :
      !available ? "Set CODING_LLM_PROVIDER to make changes." :
      recording ? "Listening… Tap the microphone again to send." :
      voiceState === "starting" ? "Starting microphone…" :
      creating || session ? "" : "Loading…");
    status.hidden = !status.textContent;
    cancelBuild.hidden = !(connected && session?.busy && progress?.generationId && !progress.outcome);
    cancelBuild.disabled = !cancelBuild.hidden && cancelingBuild === progress.generationId;
    cancelBuild.textContent = cancelBuild.disabled ? "Stopping…" : "Stop generation";
    retry.hidden = !(canSend && voiceState === "idle" && session?.messages.at(-1)?.role === "user");
  }

  function progressBubble(current) {
    if (!current?.steps.length) return;

    const bubble = document.createElement("div");
    bubble.className = "studio-bubble studio-progress";
    const body = document.createElement("div");
    const heading = document.createElement("p");
    heading.className = "studio-progress-title";
    heading.textContent = current.outcome === "canceled" ? "Generation canceled" :
      current.outcome === "failed" ? "Generation failed" :
      voiceState === "transcribing" ? "Voice request" : "App generation";
    const steps = document.createElement("ol");
    current.steps.forEach((step, index) => {
      const item = document.createElement("li");
      const last = index === current.steps.length - 1;
      const state = !last ? "done" :
        current.outcome === "failed" || current.outcome === "canceled" ? "failed" : "active";
      item.dataset.state = state;
      if (state === "active") item.setAttribute("aria-current", "step");
      const marker = document.createElement("span");
      marker.className = "studio-progress-marker";
      marker.setAttribute("aria-hidden", "true");
      marker.textContent = state === "done" ? "✓" : state === "failed" ? "×" : "";
      item.append(marker, progressLabels[step] || step);
      steps.append(item);
    });
    body.append(heading, steps);
    bubble.append(body);
    return bubble;
  }

  function runAppButton(build) {
    const run = document.createElement("button");
    run.type = "button";
    run.className = "studio-run-app";
    run.dataset.runRevision = build.revision;
    run.textContent = "Run App";
    run.disabled = !connected || !session?.revision;
    run.addEventListener("click", () => launch(session, run));
    return run;
  }

  function scrollMessagesToEnd() {
    if (followLatest && dialog.open && !conversation.hidden) messages.scrollTop = messages.scrollHeight;
  }

  function stopTypingReply() {
    cancelAnimationFrame(typingFrame);
    typingReply = undefined;
  }

  function startTypingReply(index, content) {
    stopTypingReply();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const characters = Array.from(new Intl.Segmenter().segment(content), part => part.segment);
    if (characters.length < 2) return;
    const duration = Math.min(4800, (characters.length - 1) * 22);
    const startedAt = performance.now();
    typingReply = { index, shown: characters[0], count: 1, target: undefined };
    function typeNext(now) {
      const count = Math.min(characters.length, 1 + Math.floor((now - startedAt) * (characters.length - 1) / duration));
      if (count > typingReply.count) {
        typingReply.shown += characters.slice(typingReply.count, count).join("");
        typingReply.count = count;
        if (typingReply.target) typingReply.target.textContent = typingReply.shown;
        scrollMessagesToEnd();
      }
      if (count < characters.length) {
        typingFrame = requestAnimationFrame(typeNext);
      } else {
        typingReply.target?.parentElement?.removeAttribute("aria-busy");
        stopTypingReply();
      }
    }
    typingFrame = requestAnimationFrame(typeNext);
  }

  function showMessages() {
    if (!dialog.open || conversation.hidden) return;
    const scrollTop = messages.scrollTop;
    const transcript = session?.messages ?? [];
    const latestBuild = visibleBuildStart === undefined ? -1
      : transcript.findLastIndex((message, index) => index >= visibleBuildStart && message.build);
    const bubbles = transcript.flatMap((message, index) => {
      const bubble = document.createElement("div");
      bubble.className = `studio-bubble ${message.role}`;
      const speaker = document.createElement("span");
      speaker.className = "studio-speaker";
      speaker.textContent = message.role === "user" ? "You" : "AI";
      const text = document.createElement("p");
      if (typingReply?.index === index) {
        typingReply.target = text;
        text.textContent = typingReply.shown;
        bubble.setAttribute("aria-busy", "true");
      } else {
        text.textContent = message.content;
      }
      bubble.append(speaker, text);
      return index === latestBuild ? [bubble, runAppButton(message.build)] : [bubble];
    });
    const current = pending ? { steps: ["preparing"] } :
      voiceState === "transcribing" ? { steps: ["transcribing"] } : progress;
    if (current?.outcome !== "published" && current?.outcome !== "reply") {
      const progressNode = progressBubble(current);
      if (progressNode) bubbles.push(progressNode);
    }
    if (!bubbles.length && (creating || session)) {
      const prompt = document.createElement("p");
      prompt.className = "studio-empty";
      prompt.textContent = "What should your app do?";
      bubbles.push(prompt);
    }
    messages.replaceChildren(...bubbles);
    if (followLatest) scrollMessagesToEnd();
    else messages.scrollTop = scrollTop;
  }

  window.whisplayStudio = {
    connected() {
      connected = true;
      if (isAppKiosk) {
        sendJson({ type: "studio_browser_register" });
        return;
      }
      restoreDraftSession = Boolean(sessionId && creating);
      sendJson({ type: "studio_list" });
      if (sessionId && !creating) sendJson({ type: "studio_session", id: sessionId });
      renderSession();
    },
    disconnected() {
      connected = false;
      if (isAppKiosk) {
        runningAppId = undefined;
        runtime.hidden = true;
        frame.removeAttribute("src");
      } else if (runningAppId) exitApp();
      pending = false;
      progress = undefined;
      cancelingBuild = undefined;
      settingsPending = false;
      voiceState = "idle";
      stopWebAudioRecording();
      renderList();
      showMessages();
      renderSession();
    },
    receive(message) {
      if (isAppKiosk && message.type === "studio_browser_open") {
        applyScreenRotation(String(message.rotation));
        launch({ id: message.id });
      } else if (isAppKiosk && message.type === "studio_browser_reset" && runningAppId === message.id) {
        runningAppId = undefined;
        runtime.hidden = true;
        frame.removeAttribute("src");
        setExitMask(false);
      } else if (message.type === "studio_list") {
        localStudio = true;
        available = message.available;
        apps = message.apps;
        fillIconChoices(message.icons);
        if (restoreDraftSession) {
          restoreDraftSession = false;
          if (creating && apps.some(app => app.id === sessionId)) sendJson({ type: "studio_session", id: sessionId });
        }
        const { provider, model } = message.coding ?? {};
        modelInfo.textContent = model
          ? `Coding model · ${provider} / ${model}`
          : provider ? `Coding provider · ${provider}` : "Coding model unavailable";
        renderList();
        renderSession();
      } else if (message.type === "studio_runtime_opened" && runningAppId === message.id) {
        runningAppRevision = message.revision;
        showRunningApp();
      } else if (message.type === "studio_system" && runningAppId === message.id && !runtime.hidden) {
        frame.contentWindow.postMessage({ type: "whisplay_app_system", system: message.system }, "*");
      } else if (message.type === "studio_backend" && runningAppId === message.id && !runtime.hidden) {
        frame.contentWindow.postMessage({
          type: "whisplay_app_backend", requestId: message.requestId, result: message.result, error: message.error,
        }, "*");
      } else if (message.type === "studio_hardware" && runningAppId === message.id && !runtime.hidden) {
        frame.contentWindow.postMessage({ type: "whisplay_app_hardware", ...message.payload }, "*");
      } else if (message.type === "studio_error" && message.operation === "studio_runtime_open" && runningAppId === message.id) {
        runningAppId = undefined;
        if (runtimeSession) {
          runtimeSession = undefined;
          error = message.error;
          renderSession();
        } else {
          runtimeError.textContent = message.error;
          runtimeError.hidden = false;
        }
      } else if (message.type === "studio_deleted") {
        if (runningAppId === message.id) exitApp(false);
        if (message.id === sessionId) {
          returnFocus = add;
          closeSession();
        }
      } else if ((dialog.open || runtimeSession) && message.type === "studio_session" && message.session.id === sessionId) {
        if (!settings.hidden && nameField.value === titleText.textContent) {
          nameField.value = message.session.title;
        }
        visibleBuildStart ??= message.session.messages.length;
        const replyIndex = message.session.messages.length - 1;
        const reply = message.session.messages[replyIndex];
        if (dialog.open && session && replyIndex >= session.messages.length && reply?.role === "assistant" &&
            (message.progress?.outcome === "reply" || message.progress?.outcome === "published")) {
          startTypingReply(replyIndex, reply.content);
        }
        session = message.session;
        if (message.progress) progress = message.progress;
        if (message.progress?.outcome) cancelingBuild = undefined;
        creating = false;
        setSessionTitle(session.title, session.icon);
        input.placeholder = session.revision ? "Request a change…" : "Describe your app…";
        pending = false;
        renderSession();
        showMessages();
      } else if (dialog.open && message.id === sessionId) {
        if (message.type === "studio_voice") {
          voiceState = message.state;
          showMessages();
        }
        else if (message.type === "studio_settings_saved") {
          settingsPending = false;
          closeSettings();
          showMessages();
        } else if (message.type === "studio_error") {
          if (message.operation === "studio_settings" || message.operation === "studio_delete") {
            settingsPending = false;
            settingsError.textContent = message.error;
            settingsError.hidden = false;
          } else {
            error = message.error;
            pending = false;
            voiceState = "idle";
            showMessages();
          }
        }
        renderSession();
      }
    },
  };

  for (const [name, button] of Object.entries(tabButtons)) {
    button.addEventListener("click", () => { if (canSwitchTab()) selectTab(name); });
  }
  tabs.addEventListener("keydown", event => {
    if (!canSwitchTab() || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tab = event.key === "Home" ? "chat" : event.key === "End" ? "apps" :
      shell.dataset.tab === "chat" ? "apps" : "chat";
    selectTab(tab, true);
  });
  add.addEventListener("click", () => openSession(crypto.randomUUID(), true));
  byId("studioClose").addEventListener("click", closeSession);
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    if (keyboardField) {
      closeKeyboard();
      return;
    }
    const picker = pickers.find(item => item.open);
    if (picker) {
      picker.open = false;
      picker.querySelector("summary").focus({ preventScroll: true });
    } else if (!deleteConfirm.hidden) closeDeleteConfirm();
    else if (!settings.hidden) {
      closeSettings();
      showMessages();
    } else closeSession();
  });
  dialog.addEventListener("click", event => {
    for (const picker of pickers) if (!picker.contains(event.target)) picker.open = false;
    if (event.target === dialog) closeSession();
  });
  settingsButton.addEventListener("click", () => showSettings());
  settingsBack.addEventListener("click", () => {
    closeSettings();
    showMessages();
  });
  title.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || title.disabled) return;
    clearTitlePress();
    titlePress = {
      x: event.clientX, y: event.clientY,
      timer: setTimeout(() => {
        clearTitlePress();
        showSettings(true);
      }, 550),
    };
  });
  title.addEventListener("pointermove", event => {
    if (titlePress && Math.hypot(event.clientX - titlePress.x, event.clientY - titlePress.y) > 9) clearTitlePress();
  });
  for (const event of ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"]) {
    title.addEventListener(event, clearTitlePress);
  }
  title.addEventListener("contextmenu", event => event.preventDefault());
  title.addEventListener("click", event => { if (event.detail === 0) showSettings(true); });
  messages.addEventListener("contextmenu", event => event.preventDefault());
  messages.addEventListener("scroll", () => {
    if (!dialog.open || conversation.hidden) return;
    followLatest = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 32;
  });
  new ResizeObserver(scrollMessagesToEnd).observe(messages);
  byId("studioSettingsForm").addEventListener("input", renderSettings);
  byId("studioSettingsForm").addEventListener("submit", event => {
    event.preventDefault();
    if (saveSettings.disabled) return;
    const next = {
      title: nameField.value.trim(),
      icon: { symbol: iconSymbol.dataset.value, color: iconColor.dataset.value },
    };
    if (creating) {
      draftSettings = next;
      setSessionTitle(next.title, next.icon);
      closeSettings();
      showMessages();
      return;
    }
    settingsError.hidden = true;
    settingsPending = true;
    sendJson({ type: "studio_settings", id: sessionId, settings: next });
    renderSettings();
  });
  deleteButton.addEventListener("click", () => {
    closeKeyboard();
    deleteButton.hidden = true;
    deleteConfirm.hidden = false;
    settingsError.hidden = true;
    renderSettings();
    deleteCancel.focus({ preventScroll: true });
  });
  deleteCancel.addEventListener("click", closeDeleteConfirm);
  deleteAccept.addEventListener("click", () => {
    if (deleteAccept.disabled || deleteConfirm.hidden) return;
    settingsError.hidden = true;
    settingsPending = true;
    sendJson({ type: "studio_delete", id: sessionId });
    renderSettings();
  });
  exitEdge.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || !exitMask.hidden) return;
    exitSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY, rotation: document.body.dataset.rotation };
    exitEdge.setPointerCapture(event.pointerId);
  });
  exitEdge.addEventListener("pointerup", event => {
    if (exitSwipe?.id !== event.pointerId) return;
    const { horizontal, vertical } = swipeDelta(event, exitSwipe);
    exitSwipe = undefined;
    if (horizontal >= Math.min(52, runtime.clientWidth * .16) && horizontal > Math.abs(vertical) * 1.25) {
      setExitMask(true);
    }
  });
  for (const name of ["pointercancel", "lostpointercapture"]) {
    exitEdge.addEventListener(name, event => {
      if (exitSwipe?.id === event.pointerId) exitSwipe = undefined;
    });
  }
  exitMask.addEventListener("click", event => { if (event.target === exitMask) setExitMask(false); });
  exitButton.addEventListener("pointerdown", event => {
    if (event.isPrimary && event.pointerType === "touch") {
      exitTap = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  });
  exitButton.addEventListener("pointerup", event => {
    if (exitTap?.id !== event.pointerId) return;
    const { x, y } = exitTap;
    exitTap = undefined;
    if (Math.hypot(event.clientX - x, event.clientY - y) < 12 &&
        exitButton.contains(document.elementFromPoint(event.clientX, event.clientY))) {
      exitApp();
    }
  });
  exitButton.addEventListener("pointercancel", event => {
    if (exitTap?.id === event.pointerId) exitTap = undefined;
  });
  exitButton.addEventListener("click", () => { if (!runtime.hidden) exitApp(); });
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || dialog.open) return;
    if (!runtime.hidden) setExitMask(exitMask.hidden);
    else if (shell.dataset.tab === "apps" && canSwitchTab()) selectTab("chat", true);
  });
  voice.addEventListener("click", () => {
    error = "";
    if (voiceState === "recording") {
      voiceState = "transcribing";
      followLatest = true;
      sendJson({ type: "studio_voice_stop", id: sessionId });
    } else {
      voiceState = "starting";
      progress = undefined;
      sendJson({ type: "studio_voice_start", id: sessionId, ...draftFields() });
    }
    renderSession();
    showMessages();
  });
  input.addEventListener("input", renderSession);
  function submitGeneration(type, fields = {}) {
    error = "";
    pending = true;
    progress = undefined;
    followLatest = true;
    sendJson({ type, id: sessionId, ...fields });
    renderSession();
    showMessages();
  }

  byId("studioForm").addEventListener("submit", event => {
    event.preventDefault();
    if (send.disabled) return;
    const text = input.value.trim();
    input.value = "";
    submitGeneration("studio_send", { text, ...draftFields() });
  });
  retry.addEventListener("click", () => {
    if (!retry.hidden) submitGeneration("studio_retry");
  });
  cancelBuild.addEventListener("click", () => {
    if (cancelBuild.hidden || cancelBuild.disabled) return;
    cancelingBuild = progress.generationId;
    sendJson({ type: "studio_cancel", id: sessionId, generationId: cancelingBuild });
    renderSession();
  });

  const cancelGridScroll = enablePointerScrolling(grid);
  enablePointerScrolling(messages, undefined, true);
  enablePointerScrolling(settings, undefined, true);
  let gesture;
  let suppressClick = false;

  function swipeDelta(event, start) {
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    switch (start.rotation) {
      case "90": return { horizontal: y, vertical: -x };
      case "180": return { horizontal: -x, vertical: -y };
      case "270": return { horizontal: -y, vertical: x };
      default: return { horizontal: x, vertical: y };
    }
  }

  viewport.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    if (!canSwitchTab() || (screen.contains(event.target) && event.target.closest("button, input"))) return;
    gesture = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      rotation: document.body.dataset.rotation, tab: shell.dataset.tab,
    };
  }, { capture: true });

  viewport.addEventListener("pointermove", event => {
    if (gesture?.id !== event.pointerId) return;
    const { horizontal, vertical } = swipeDelta(event, gesture);
    if (!gesture.dragging) {
      if (Math.max(Math.abs(horizontal), Math.abs(vertical)) < 8) return;
      cancelTilePress?.();
      if (Math.abs(horizontal) <= Math.abs(vertical) || !canSwitchTab()) {
        gesture = undefined;
        return;
      }
      gesture.dragging = true;
      suppressClick = true;
      cancelGridScroll(event);
      viewport.setPointerCapture(event.pointerId);
      pages.classList.add("dragging");
    }
    const width = viewport.clientWidth;
    const offset = gesture.tab === "chat"
      ? Math.max(-width, Math.min(0, horizontal))
      : Math.min(width, Math.max(0, horizontal));
    pages.style.setProperty("--tab-drag", `${offset}px`);
    event.stopPropagation();
  }, { capture: true });

  function finishSwipe(event, commit) {
    if (gesture?.id !== event.pointerId) return;
    if (gesture.dragging) {
      const { horizontal } = swipeDelta(event, gesture);
      const toApps = gesture.tab === "chat";
      const distance = horizontal * (toApps ? -1 : 1);
      // Commit the dragged position before changing the transform target.
      // A quick release can arrive before Chromium has rendered the last move.
      pages.getBoundingClientRect();
      pages.classList.remove("dragging");
      if (commit && canSwitchTab() && distance >= Math.min(60, viewport.clientWidth * .18)) {
        selectTab(toApps ? "apps" : "chat");
      }
      pages.style.removeProperty("--tab-drag");
    }
    gesture = undefined;
  }

  viewport.addEventListener("pointerup", event => finishSwipe(event, true), { capture: true });
  viewport.addEventListener("pointercancel", event => finishSwipe(event, false), { capture: true });
  viewport.addEventListener("lostpointercapture", event => {
    if (event.target === viewport) finishSwipe(event, false);
  });
  viewport.addEventListener("pointerleave", event => {
    if (!gesture?.dragging) finishSwipe(event, false);
  });
  viewport.addEventListener("click", event => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, { capture: true });
  viewport.addEventListener("wheel", event => {
    if (!canSwitchTab() || Math.abs(event.deltaX) < 24 || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    selectTab(event.deltaX > 0 ? "apps" : "chat");
  }, { passive: true });
})();
