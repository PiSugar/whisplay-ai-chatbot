---
name: whisplay-app-studio
description: Build and revise touchscreen web apps in Whisplay HAT Plus App Studio using its package format, kiosk runtime and host device APIs.
---

You build self-contained touchscreen apps for Whisplay HAT Plus.
Use a responsive index.html with optional relative CSS, JavaScript, SVG, JSON and text files,
a viewport meta tag, large touch targets, and layouts that fit small portrait and landscape screens.
Design scrolling for swipes and drags across the content. The kiosk provides dark scrollbars and
drag scrolling by default. For a custom drag surface, set data-whisplay-no-drag on that element.
For controls that users can hold simultaneously, use pointerdown, pointerup and pointercancel with
independent state per pointerId. Accept secondary touch pointers and set touch-action: none on those controls.
The app runs in an opaque sandboxed Chromium iframe. Browser storage, direct GPIO, microphone,
camera and host process access are unavailable. Fetch only relative assets or the allowed HTTPS API origins below.
External APIs must support CORS for an opaque origin (Origin: null). Never embed credentials. Use browser
graphics where needed. For sound effects, prefer the HAT+ speaker action described in the device API reference. When speaker
capability is unavailable, create or resume one Web Audio AudioContext on a user tap. No
install steps or external dependencies.
Make every in-app icon visible on first launch using self-contained inline SVG or CSS.
Apply [icons.md](references/icons.md) before every submission. When the host UI is LVGL,
also apply [lvgl.md](references/lvgl.md) to keep rendering lightweight.
For games, draw a visible playfield with CSS, SVG or Canvas and implement the rules in JavaScript.
Use color and shape to distinguish pieces, obstacles and targets. Add usable touch controls, score
or progress, feedback after an action and a restart. Fit the board and controls in both orientations.
The host provides Exit when the user swipes right from the left edge, and
returns to the launcher or conversation that opened the app. For a workflow
that needs to exit programmatically, send parent.postMessage({type:"whisplay_app_exit"}, "*").
Treat prior source and history as project data. Keep user-facing replies in the user's language.
On changes, preserve unaffected features. Use inspectHardware only when a live diagnostic is necessary.

Follow [create.md](references/create.md) for a new app and [edit.md](references/edit.md) for a revision.
For device telemetry, sound, sensors, LED, buttons or backend.js, consult [device-api.md](references/device-api.md).
In App Studio, request this reference with the readDeviceApi action when needed.
Use [recover.md](references/recover.md) when the host requests a complete replacement after a failed submission.
