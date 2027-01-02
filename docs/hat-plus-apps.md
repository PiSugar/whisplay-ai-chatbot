# Generate apps on Whisplay HAT Plus

Set `CODING_LLM_PROVIDER` in `.env` and restart the chatbot. Use the provider's existing
credentials and model setting. Set `CODING_LLM_MODEL` to use a separate model for
app generation. The configured `ASR_SERVER` transcribes app requests.

Supported providers are OpenAI, Anthropic, Gemini, DeepSeek, Qwen, Kimi, MiniMax,
Grok, Volcengine Doubao, OpenRouter, Atlas Cloud, Requesty, Atlara, Hopscotch, Straitly,
Cheaper Inference, BF16, TrustedRouter, Anubis Router, QuickSilver Pro, Ollama, and
EAI182X. Choose a coding-capable model with enough context and
output capacity for complete app packages. The chatbot passes recent app messages, device capabilities, and
the current app source to the selected provider.

App Studio defaults to `CODING_LLM_MODE=skill`. The host loads the bundled
[App Studio skill](../skills/whisplay-app-studio/SKILL.md) and the instructions
for creating, editing, or repairing an app. Models can request the device API
reference as needed. Both modes require a model and endpoint that support function calling.

For a smaller offline model, set
`CODING_LLM_MODE=prompt` in `.env` and restart the chatbot. Each build request
includes the full runtime guide.
Both modes use the same validation, revision history and retry handling.

On the device, use the **Chat** and **App** tabs in the header or swipe left and
right between them. The Apps page shows the active coding provider and model
at the bottom. Tap **+** after the app tiles. On Lyra with LVGL, hold the
physical button or the on-screen microphone, speak when the title shows
**Recording…**, then release to send. **Transcribing…** appears while the
device processes the recording. In the browser UI, tap the microphone to
start and tap it again to send. You can also type a request.
An app starts saving after its first sent request. The coding model suggests
a title unless you already named it. If the model omits a title, Whisplay asks
the same model for a title separately. The conversation shows
progress while the coding model works and plays a short tone when the app is
published. If a request fails, **Retry** resends the saved prompt
from the same conversation. Tap a generated app to
run it. Hold its tile to reopen the conversation and ask for changes. With
a keyboard, focus the tile and press **F2**. In the conversation, open App
Settings to edit the name, icon, and icon color or to delete the app after
confirmation. Holding the conversation title opens the name field. To leave an
app, swipe right from the left edge and tap **Exit** in the lower-left corner.
Tapping elsewhere dismisses the controls. Exit returns to the screen where the
app was opened.

Sending a request scrolls the generation conversation to the latest message.
The conversation shows build steps and offers **Stop generation**. Stopping
keeps the last published app and the request so it can be retried. Once the
coding model finishes, its reply appears character by character. After a
successful build, the progress card becomes a **Run App** button and replaces
the previous button in that conversation. It opens
the current published version and returns to the same conversation when the
app closes. Closing the conversation clears the build controls and keeps the
messages.

In both modes, all coding providers submit builds, edits, and retries through
`submit_app_action`. Targeted updates can use exact replacements in saved
files. If tool output is unusable, the app builder retries once and asks for a
complete package. App naming uses `submit_app_title`. Failed builds keep the
last published version.

The launcher is available on the local HAT Plus kiosk or at the loopback HAT
Plus URL. App source, revisions, and messages are stored in the installation's
`.whisplay-apps/` directory and survive chatbot restarts and runtime data cleanup.

## App capabilities

The entry point is `index.html`. An app can include separate CSS, JavaScript,
JSON, SVG, or text files in subdirectories and reference them by relative URL.
The generator submits the entry document as `html` and the optional asset map
as `files`. A targeted edit can specify `file` and defaults to `index.html`.
The launcher also supports existing single-document apps.
The kiosk applies dark scrollbar styling and drag scrolling on scrollable
content by default. Touchscreens with native touch events use browser swipes.
Use `data-whisplay-no-drag` on an element that handles its own drags.
For simultaneous on-screen controls, track each `pointerId` independently on
`pointerdown`, `pointerup`, and `pointercancel`, and set `touch-action: none` on
the controls. On labwc, the display orientation script configures the selected
touchscreen to send native touch events to the browser.

An app can request status and system information or exit through the host.

```javascript
parent.postMessage({ type: "whisplay_app_exit" }, "*");
parent.postMessage({ type: "whisplay_app_status" }, "*");
parent.postMessage({ type: "whisplay_app_system" }, "*");
```

The status message returns `{ type, batteryLevel, battery, networkConnected }`. The
system message returns `{ type, system }`, which includes `board`, `platform`,
`kernel`, `architecture`, `cpuCount`, `cpuModel` (string or null), `loadavg`,
`uptimeSeconds`, and `memory`. `cpuPercent` reports total CPU utilization from
sampled CPU time, and `cpuCorePercents` reports percentages per logical CPU.
A value can be null until two samples are available. The three `loadavg` values
are system load averages over 1, 5, and 15 minutes. The `memory` object reports `total`, `free`,
`available`, and `used` in bytes. The flat byte counters are available for
compatibility. System information is available once per second while the app owns
the runtime. Verify `event.source === parent` on replies.

If a PiSugar 2, 2 Pro, or 3 is detected, `battery` and `system.battery` contain
`{ model, level, charging }`. `level` is the percentage. `charging` is true
while charging and false when discharging, full, or intentionally paused.
Unavailable values are null. The same object is available to `backend.js`
and the detected battery is included in the coding prompt.

Set `WHISPLAY_APP_API_ORIGINS` to a comma-separated list of trusted HTTPS origins
such as `https://api.example.com`. Apps can use browser `fetch` to call those
APIs. The API must support CORS from an opaque origin, for example by allowing
`Origin: null` or public wildcard access for credential-free requests. An empty
list grants no external API access. Requests go directly from the browser.
The sandbox isolates apps from host files, local services, and the chatbot's
microphone and camera.

### App backend

Include `backend.js` in the package to run JavaScript in a separate QuickJS
WebAssembly sandbox on the device. Each app launch starts a fresh backend.
It retains in-memory state until the app exits or disconnects. The source is
executed on the device and is excluded from the browser asset route.

```javascript
globalThis.appBackend = {
  onStart(system) {},
  handleRequest(method, params, system) {
    if (method === "memory") return system.memory;
    throw new Error("Unknown method");
  },
  onStop(system) {},
};
```

The frontend sends `{ type: "whisplay_app_backend", requestId: "1", method: "memory", params: {} }`
to its parent. The reply has the same type and request ID, with `result` or
`error`. Handlers are synchronous and have execution, memory, and message size
limits. The backend receives system snapshots through its handler arguments.
External HTTPS calls use the browser API allowlist described above.

### HAT+ hardware at runtime

While a generated app is open, it owns the chatbot's RGB LED, physical button,
and motion sensor stream. Closing the app or losing the kiosk connection ends
the lease and returns the LED and button to the chatbot. A second client cannot
open another app during the lease. Games should check peripheral availability
and provide touch controls when hardware is missing.

Send structured requests to the host and handle the matching message event.

```javascript
const hardware = (action, fields = {}) =>
  parent.postMessage({ type: "whisplay_app_hardware", action, ...fields }, "*");

window.addEventListener("message", ({ source, data }) => {
  if (source !== parent || data?.type !== "whisplay_app_hardware") return;
  if (data.event === "ready") {
    if (data.capabilities.led) hardware("led", { color: "#44f28a" });
    if (data.capabilities.gyroscope || data.capabilities.magnetometer) hardware("start_sensors");
  }
});
hardware("info");
```

`button` events contain `pressed`. `sensors` events contain `gyroscope` in
degrees per second and `magnetometer` in raw counts. Each is an `{x,y,z}`
vector or `null`. The sample rate is approximately 20 Hz. The axes refer to
the unrotated screen, with positive X right, positive Y up, and positive Z
out of the screen. An app can call `stop_sensors` when it no longer needs samples.
The QMI8658B and MQC5883P sensor reader uses the HAT+ I²C bus as the chatbot user.

Read flags from `data.capabilities` in the `ready` event. The host also exposes
top-level flags for compatibility with previously generated apps.
When `capabilities.speaker` is true, play short effects through the same ALSA
output as the chatbot. Call `hardware("tone", { frequency: 660, durationMs: 160 })`
for a steady tone, or pass `endFrequency` for a sweep. Frequencies are integers
from 60 to 3000 Hz, and duration is an integer from 60 to 500 ms. The host plays
one tone at a time and emits `tone_finished` with `played` after an accepted tone
completes. The host stops playback when the app closes.

For a sequence, pass `{ notes: [...] }` with 1–8 notes totaling at most 2000 ms.
Each note accepts `waveform` (sine, triangle, square or sawtooth), relative `volume`
(0–1), and nonnegative integer `attackMs` and `releaseMs` whose sum fits the note.
Defaults are sine, full effect volume, 5 ms attack and 45 ms release, shortened to fit.
Lyra disables Web Audio in generated apps. On Raspberry Pi, Web Audio can be used
on a user gesture when the host speaker is unavailable.

## Optional privileged diagnostic

The coding provider can request the fixed `vcgencmd get_throttled` diagnostic.
The host returns only the parsed Raspberry Pi throttling flags. On systems
where the chatbot user already has access to `vcgencmd`, no configuration
is needed. If the command requires root, the administrator can use `visudo`
to grant the exact command to the chatbot's Linux user. For example, for
a service run as `pi`:

```sudoers
pi ALL=(root) NOPASSWD: /usr/bin/vcgencmd get_throttled
```

Set `CODING_LLM_SUDO_DIAGNOSTICS=true` in `.env` to let the diagnostic retry
with `sudo -n`. Authentication stays with Linux. The coding provider receives
no password, sudo prompt, command arguments, or process output beyond the
parsed flags.
