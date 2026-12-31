# Whisplay AI Chatbot - Agent Documentation

> **Note:** This file is intended for AI coding agents. Please keep it updated when making architectural changes.

## Project Overview

Whisplay AI Chatbot is a pocket-sized AI chatbot device built for Raspberry Pi Zero 2W / Pi 5. It features voice interaction (press button, speak, get spoken responses), an LCD display with emoji/status visualization, RGB LED indicators, and extensible AI backend support.

**Key Capabilities:**
- Multi-provider ASR (Automatic Speech Recognition): Tencent, Volcengine, OpenAI, DeepSeek, Gemini, Whisper, Vosk, local models
- Multi-provider LLM: OpenAI, Gemini, Claude, Ollama, Qwen, Volcengine Doubao, and more
- Multi-provider TTS: Google, Volcengine, Piper, espeak-ng, local models
- Image generation and vision understanding
- RAG (Retrieval-Augmented Generation) with Qdrant vector database
- Wake word detection for hands-free operation
- Plugin system for third-party extensions
- Web-based display simulation for development

## Technology Stack

### Core Technologies
| Component | Technology |
|-----------|------------|
| Main Runtime | Node.js 22 or later + TypeScript. Both basic images provision Node.js 22. |
| Hardware Interface | Python 3 + RPi.GPIO / gpiod |
| UI Rendering | Python Pillow (PIL) + socket communication |
| Package Manager | yarn (preferred) or npm |
| Build Tool | TypeScript Compiler (tsc) |

### Key Dependencies
- **Web Framework**: Koa.js (HTTP server)
- **WebSocket**: ws (real-time communication)
- **AI SDKs**: @anthropic-ai/sdk, openai, @google/genai
- **Vector DB**: @qdrant/js-client-rest
- **Hardware**: spidev, onnxruntime-node
- **Audio**: get-audio-duration

### Hardware Requirements
- Raspberry Pi Zero 2W or Pi 5 (8GB RAM recommended for offline)
- PiSugar Whisplay HAT (LCD 240x280, speaker, microphone, RGB LED, button)
- PiSugar 3 battery (1200mAh or 5000mAh for Pi 5)
- WM8960 audio codec

## Project Structure

```
whisplay-ai-chatbot/
├── src/                          # Main TypeScript source code
│   ├── index.ts                  # Application entry point
│   ├── index-knowledge.ts        # Knowledge base indexing tool
│   ├── configure-env.ts          # Interactive .env configuration tool
│   ├── upgrade-env.ts            # Environment upgrade tool
│   ├── cloud-api/                # AI service providers
│   │   ├── interface.ts          # Common provider interfaces
│   │   ├── server.ts             # Provider factory/dispatcher
│   │   ├── proxy-fetch.ts        # Proxy-aware fetch wrapper
│   │   ├── type.d.ts             # Shared type definitions
│   │   ├── openai/               # OpenAI ASR/LLM/TTS/Vision
│   │   ├── gemini/               # Google Gemini services
│   │   ├── volcengine/           # ByteDance VolcEngine
│   │   ├── tencent/              # Tencent Cloud
│   │   ├── local/                # Local/offline providers
│   │   │   ├── ollama-*.ts       # Ollama integration
│   │   │   ├── whisper-*.ts      # Whisper ASR variants
│   │   │   ├── piper-*.ts        # Piper TTS
│   │   │   └── llm8850*.ts       # LLM8850 accelerator
│   │   └── ...
│   ├── core/                     # Core business logic
│   │   ├── ChatFlow.ts           # Main chat flow controller
│   │   ├── StreamResponsor.ts    # Streaming response handler
│   │   ├── Knowledge.ts          # RAG knowledge management
│   │   └── chat-flow/            # State machine for chat flow
│   ├── device/                   # Hardware abstraction
│   │   ├── display.ts            # LCD display controller
│   │   ├── audio.ts              # Audio playback/recording
│   │   ├── battery.ts            # Battery monitoring
│   │   ├── wakeword.ts           # Wake word detection
│   │   ├── web-display.ts        # Web-based display sim
│   │   └── ...
│   ├── plugin/                   # Plugin system
│   │   ├── types.ts              # Plugin interface definitions
│   │   ├── registry.ts           # Plugin registry
│   │   ├── loader.ts             # External plugin loader
│   │   └── builtin*.ts           # Built-in provider plugins
│   ├── config/                   # Configuration modules
│   │   ├── llm-config.ts         # LLM configuration
│   │   ├── llm-tools.ts          # Tool definitions
│   │   └── custom-tools/         # Custom tool templates
│   ├── utils/                    # Utility functions
│   └── type/                     # Global TypeScript types
├── python/                       # Python hardware interface
│   ├── whisplay.py               # Hardware board abstraction (GPIO, SPI, LCD)
│   ├── chatbot-ui.py             # UI rendering server (socket-based)
│   ├── camera.py                 # Camera module integration
│   ├── hat-plus-button.py         # Hat Plus GPIO button and RGB LED controller
│   ├── whisplay_client.py        # External Whisplay daemon detection/adaptation
│   ├── wakeword.py               # Wake word detection host
│   ├── utils.py                  # Python utilities
│   ├── speech-service/           # Speech recognition hosts
│   ├── status-bar-icon/          # UI icon renderers
│   └── test/                     # Hardware test scripts
├── cli/                          # Bash CLI implementation
│   ├── commands.sh               # Main command dispatcher
│   ├── plugin.sh                 # Plugin management
│   ├── plugin-create.sh          # Plugin scaffolding
│   └── service.sh                # systemd service management
├── bin/whisplay                  # CLI entry point (bash)
├── docker/                       # Docker compose for local services
│   ├── docker-compose.yml        # Ollama, faster-whisper, piper
│   ├── faster-whisper-http/      # Faster Whisper HTTP server
│   └── piper-http/               # Piper TTS HTTP server
├── packaging/pi-gen/             # Basic and Pi 5 Offline image builds and releases
├── wiki/                         # Documentation (GitHub wiki)
├── data/                         # Runtime data (recordings, images, knowledge)
└── patches/                      # patch-package patches
```

## Build and Development Commands

### Initial Setup
```bash
# Install all dependencies (Node.js, Python, fonts)
bash install_dependencies.sh

# Create environment file
cp .env.template .env
# Edit .env with your API keys and configuration
```

### Build Commands
```bash
# Build TypeScript (compiles src/ to dist/)
npm run build
# or
yarn build

# Full rebuild with dependencies
bash build.sh

# CI image build inputs
# See packaging/pi-gen/ for the Raspberry Pi OS release pipeline
```

Version tags on commits reachable from master trigger four parallel Raspberry Pi builds on native ARM64 GitHub-hosted runners.
Both hardware variants share the base pi-gen stage.
`WHISPLAY_IMAGE_MODEL` selects the hardware, and `WHISPLAY_IMAGE_PROFILE`
selects Basic or Pi 5 Offline. The Basic HAT
image uses the classic Whisplay driver, U-Boot splash, hardware daemon, and
app registration service. The HAT+ image builds the display and audio modules
from the `whisplay-plus` repository for every packaged kernel ABI and starts
the chatbot from a desktop launcher. All Raspberry Pi images use the
driver's ALSA profile. The `playback` PCM converts TTS to 48 kHz stereo
S16_LE through dmix, with dsnoop for shared capture. Each release resolves
the latest main commit of each driver repository once for ALSA, independently
of the stable kernel driver tag. Basic and Offline use the same profile per
board and record its commit in `/etc/whisplay-image/alsa-release`.
All four images install the PiSugar battery module
for each packaged kernel ABI, using the matching prebuilt release asset or
building against the image's kernel headers when the asset is unavailable.
The driver loads when the I²C adapter appears. The HAT+ image places the
battery widget first in the desktop panel's default left widget list.
Each tag build resolves the latest stable release of each Whisplay driver,
PiSugar Power Manager, Sugar Wi-Fi Config, and PiSugar U-Boot before starting
the image matrix. Release notes list the versions recorded in the built images.
For HAT+, pi-gen installs the matching Plymouth theme and rebuilds both
firmware initramfs files with the panel and DSI drivers. Each image configures
its own device-tree overlay and `WHISPLAY_HAT_MODEL` before flashing. Both Pi 5
Offline images add bundled models and chatbot-managed
Faster Whisper and Piper HTTP. Gemma thinking defaults to off. The HAT daemon
autostarts the offline chatbot, and the HAT+ starts it at desktop login.

The Luckfox release job builds the application bundle in a linux/arm/v7 container on an ARM64 runner with QEMU and uploads the archive and checksum. The `build-lyra-image` job uses that exact bundle, the verified R2 Buildroot
base and a separately cached kernel and CRIU from `packaging/lyra/`.
The Lyra Buildroot host installs the Lyra-specific Sugar Wi-Fi Config binary from the resolved stable release and loads aic_btusb before the generic Bluetooth driver for BLE provisioning.
On Luckfox Lyra Zero W, S34lyra-antenna selects the onboard antenna by driving
GPIO55 high before S35wifibt-poweron.sh. Keep the board check on both start and stop.
Keep AIC8800 Wi-Fi options identical for USB hotplug (modprobe.d) and the
explicit wifibt-init insmod path. The driver can load before the init script.
The Buildroot service `packaging/lyra/S99whisplay-wifi` checks the wlan0
gateway with ARP and requests reassociation after three failed checks on a
stable link. Use uptime for the retry interval because the clock jumps at sync.
The Lyra image enables a 192 MiB swap file on the root filesystem before the
kiosk starts so Chromium can retain frequently used file pages across app launches.
The tag already contains the LVGL and kiosk fixes. Do not reapply the
image-builder patches for v2.9.5. Publication requires all five images.
Keep the Raspberry Pi table at four columns of images and the Lyra guide
link below it. Asset names stay fixed within a tag. Reruns replace matching assets
and remove obsolete parts for the same image. Images at or above the GitHub
per-file limit are split into 1900 MiB parts. Release notes use software versions
from the finished images and keep the existing changelog.

### Run Commands
```bash
# Start the chatbot service
bash run_chatbot.sh

# Start with npm/yarn directly (after build)
npm start
# or
yarn start
```

### CLI Commands
The `whisplay` CLI is installed to `/usr/local/bin/whisplay` during setup:

```bash
# Plugin management
whisplay plugin create                    # Create new plugin from template
whisplay plugin install <github-url>      # Install plugin from GitHub
whisplay plugin remove <plugin-name>      # Remove installed plugin
whisplay plugin list                      # List installed plugins
whisplay plugin update <name|--all>       # Update plugin(s)

# Service management
whisplay service install                  # Install systemd service
whisplay service uninstall                # Remove systemd service
whisplay service start|stop|restart       # Control service
whisplay service status                   # Check service status

# Utilities
whisplay update                           # Pull latest code, select or install Node.js 22, install deps, build
whisplay configure                        # Interactively manage .env by category
whisplay index-knowledge                  # Index knowledge base
whisplay upgrade-env                      # Upgrade .env to latest template
whisplay help                             # Show help
```

### Knowledge Base Indexing
```bash
# Index documents for RAG
bash index_knowledge.sh
# or via CLI
whisplay index-knowledge
```

## Code Style and Conventions

### TypeScript
- **Target**: ES2020, CommonJS modules
- **Strict mode**: Enabled
- **Path resolution**: Use relative imports within src/
- **File naming**: kebab-case for files, PascalCase for classes

### Python
- **Style**: PEP 8
- **Hardware abstraction**: `python/whisplay.py` provides cross-platform GPIO
- **Platform support**: Raspberry Pi (RPi.GPIO) and Radxa (gpiod)

### Key Conventions
1. **Environment variables**: All configuration via `.env` file, accessed through `process.env`
2. **Audio files**: Stored in `data/recordings/`, auto-cleaned on startup if configured
3. **Plugin development**: Always read config from `ctx.env`, never `process.env` directly
4. **Error handling**: Use try-catch with meaningful error messages; hardware errors should be non-fatal where possible
5. **Logging**: Use `console.log/time/timeEnd` for debugging; Python side uses print with prefixes like `[Server]`, `[Camera]`

## Plugin System Architecture

### Plugin Types
| Type | Interface | Environment Variable |
|------|-----------|---------------------|
| ASR | `ASRProvider.recognizeAudio()` | `ASR_SERVER` |
| LLM | `LLMProvider.chatWithLLMStream()` | `LLM_SERVER` |
| TTS | `TTSProvider.ttsProcessor()` | `TTS_SERVER` |
| Image Generation | `ImageGenerationProvider.addImageGenerationTools()` | `IMAGE_GENERATION_SERVER` |
| Vision | `VisionProvider.addVisionTools()` | `VISION_SERVER` |
| LLM Tools | `LLMToolsProvider.getTools()` | *(all active)* |

### Plugin Loading Order
1. Built-in plugins registered
2. `plugins/` directory (alphabetical)
3. `whisplay-plugin-*` npm packages (alphabetical)
4. Later plugins override earlier ones with same name

### Creating a Plugin
```bash
# Use CLI for scaffolding
whisplay plugin create

# Or manual: create in plugins/my-plugin/index.js
module.exports = {
  name: "my-plugin",
  displayName: "My Plugin",
  version: "1.0.0",
  type: "tts", // or "asr", "llm", etc.
  activate(ctx) {
    // ctx.env - merged global + plugin env
    // ctx.pluginEnv - plugin-only env
    // ctx.imageDir - output directory for images
    // ctx.ttsDir - temp directory for TTS
    return {
      async ttsProcessor(text) {
        // Implementation
        return { buffer, duration };
      }
    };
  }
};
```

## Hardware Abstraction Layer

### EAI182X-M2 Inference

Select `eai182x` independently for LLM, vision, ASR, or TTS. Chat and vision
use RKLLM3 Server's local Chat Completions endpoint. The default model alias
is `Qwen3.5-2B`. Set `EAI182X_LLM_MODEL=Qwen3.5-4B` when serving that variant.
With the same model alias selected for both, the next chat turn carries the
captured photo and retains
the latest attachment in history. ASR and TTS invoke the RKNN3 Model Zoo
Qwen3-ASR and VITS demos locally. The ASR provider transcribes finished recordings and
normalizes input to mono 16 kHz PCM WAV. The TTS provider returns WAV to the
existing audio playback path. See [EAI182X-M2 setup](docs/eai182x-m2.md).

### WhisplayBoard Class (`python/whisplay.py`)
Cross-platform hardware abstraction supporting Raspberry Pi and Radxa boards:

```python
whisplay = WhisplayBoard()  # Auto-detects platform
whisplay.set_rgb(r, g, b)   # RGB LED control
whisplay.set_backlight(brightness)  # LCD backlight (0-100)
whisplay.draw_image(x, y, w, h, rgb565_data)  # Display buffer
whisplay.on_button_press(callback)
whisplay.on_button_release(callback)
```

### Communication Protocol
- **Node.js** (TypeScript) ↔ **Python** (UI renderer) via TCP socket on port 12345
- JSON messages with newline delimiter
- Key message types: `button_pressed`, `button_released`, `camera_capture`, display updates

### Whisplay Hat Plus Input and Camera UI
- When the external `whisplay-daemon` is unavailable, `src/device/display.ts` starts
  `python/hat-plus-button.py` to monitor the Hat Plus physical button on BCM GPIO17
  and drive its active-low RGB LED on BCM GPIO25/24/23 using software PWM.
  Display RGB updates reach this process as newline-delimited JSON on stdin.
  On gpiod v2, LED outputs that cannot sink LOW use an input pull-down fallback;
  a channel that still reads HIGH logs a hardware warning.
  It releases the LED with all channels off on exit and leaves the DSI display
  and backlight under desktop control.
- The physical button keeps push-to-talk behavior while idle and becomes the shutter
  while camera mode is active. Hat Plus does not use the double-click camera shortcut.
- Physical button presses and accepted wake words wake the display when Linux
  has bound a DSI device to the Whisplay Plus panel driver. The app uses `wtype`
  on labwc/Wayland and `xdotool` on X11 to signal activity so the desktop can
  resume and restart its screen-blanking timer.
- The Hat Plus browser UI exposes a camera entry button when `ENABLE_CAMERA=true`,
  plus shutter, back, and tap-to-focus controls in the camera preview.
- Both HAT+ images set `single_click=1` and `quick_exec=0` for pi in
  `~/.config/pcmanfm/default/pcmanfm.conf`. A single tap opens desktop items
  and folders. Keep an executable `Type=Application` entry on the desktop
  so PCManFM-Pi shows the Execute File confirmation before launching the app.
  The Offline shortcut and autostart entry both use the Ollama-aware launcher.
- The Hat Plus kiosk checks Chromium's first navigation over a private DevTools
  pipe. It retries the local UI URL if Chromium starts on a blank or error page.
  On Wayland it uses the configured DSI output's logical size, including the
  desktop transform, and reapplies fullscreen when the page viewport differs.
  Its Chromium launcher explicitly uses the basic password store for the kiosk
  profile to avoid desktop keyring setup prompts.
- Generated apps can request short sound effects through the HAT+ hardware
  bridge. The host renders bounded note sequences to one PCM buffer and plays
  it with aplay through ALSA until completion or hardware lease release.
  Lyra (WHISPLAY_LUCKFOX_CHROOT=1) disables Web Audio in generated frames.
  Keep the shared sound guide and browser forwarding fields in sync.
- The local Hat Plus kiosk pauses chat wake-word detection and push-to-talk in
  Apps, Settings, the conversation list, and the camera preview. Leaving Chat
  cancels any chat capture. The Apps recorder and hardware controls remain available.
- Hat Plus Settings offers clockwise app UI rotation at 0°, 90°, 180°, or 270°.
  The kiosk browser persists the angle in local storage and reapplies it on
  launch. CSS rotates the app surface and its settings overlay, and camera
  focus taps are mapped back to the preview's coordinates.
- The Hat Plus desktop orientation script preserves native multi-touch by
  setting `mouseEmulation="no"` on the mapped labwc touchscreen.
- Hat Plus enables in-memory conversations automatically. The list button
  shows first-input titles and timestamps. The browser defaults to chat bubbles
  and saves the chosen display mode locally. The backend sends the active
  transcript on connect or switch and sends updates while replies stream.
  Providers with a single mutable history restore text dialogue on switch.
- `python/camera.py` accepts normalized `focus` coordinates and uses Picamera2 autofocus
  windows when the connected camera exposes autofocus controls.
- Native HAT+ and web previews use `src/device/camera-daemon.ts`. Each preview
  owns a stream ID. Only a refused preview start can launch the daemon and retry.
  Never retry a shutter automatically. Classic HAT uses Python CameraThread.
- A hung CSI shutter exits the isolated camera daemon after 12 seconds, or
  5 seconds with `WHISPLAY_CAMERA_HIGH_QUALITY=true`. The next preview starts
  a new daemon. USB retains its FFmpeg timeout. Restart the camera daemon
  when upgrading to pick up the protocol and camera settings.
- With `ENABLE_CAMERA=true`, set `USB_CAMERA_DEVICE` to a V4L2 capture
  node to use a USB webcam for both server-side preview and shutter. Prefer a
  stable `/dev/v4l/by-id/` path. `USB_CAMERA_SIZE` defaults to `640x480`
  and must be supported by the webcam. The camera daemon uses FFmpeg for USB
  capture and releases the webcam when preview stops. Raspberry Pi images include FFmpeg.
  If it is missing, the HAT+ preview displays an installation hint. Tap-to-focus is available
  through Picamera2 on supported camera modules.
- `whisplay configure` groups capture settings under **Camera**.
  `USB_CAMERA_ROTATION` rotates USB previews and JPEGs clockwise by
  0, 90, 180, or 270 degrees. The app applies it on startup, including when
  an updated camera daemon is already running.
- The app checks the configured USB capture node at startup and while running.
  Hat Plus shows the camera entry when the node is present. Disconnecting the
  webcam exits camera mode, and reconnecting restores the entry without an app
  restart. Missing USB devices reject shutter requests.

### Whisplay HAT Plus App Generation

The local kiosk has shared Chat and App tabs and tracks horizontal swipes
between pages. The app launcher displays the configured coding model and
its creation tile follows the installed app tiles. Its
voice composer reserves the existing microphone and ASR without entering the
ordinary chat conversation. On Lyra, the LVGL session dialog claims the physical
button through `studio_voice_focus`. The initiating input owns the release.
Leaving the dialog cancels capture, and a running app keeps button priority.
The editor displays voice state in the title because the native microphone
image button cannot show label updates. `CODING_LLM_PROVIDER` selects a separate model
client. App Studio loads the bundled `skills/whisplay-app-studio` workflow by stage.
Both coding modes include the offline icon guide on every build, edit and
recovery. The LVGL host also loads the low-cost rendering guide for Chromium.
`CODING_LLM_MODE=prompt` selects the full guide for smaller offline models. Both modes require function calling.
Per-app source and dialogue are saved atomically in `.whisplay-apps/`.
Generated apps run in an opaque iframe with an index.html entry point and
optional revision-scoped assets. They can request battery, connectivity and
system status through the host. An optional backend.js runs per app lease in
a QuickJS WebAssembly sandbox and receives a system snapshot on each request.
In LVGL mode, the registered Chromium app host receives runtime and hardware
events while LVGL handles chat display updates and App Studio editor updates.
The prompt and runtime expose PiSugar 2/3 model, percent and charging state
from the kernel power supply or PiSugar Power Manager.
The kiosk supplies default drag scrolling and dark scrollbars. `WHISPLAY_APP_API_ORIGINS` authorizes direct
browser fetches to configured HTTPS origins. A running app leases the HAT+ RGB LED, physical button and motion
sensors from the kiosk. Exiting releases the peripherals and returns to the
launcher or the conversation that opened the app. Generation reports build
stages and supports cancellation. The UI reveals new model replies character by
character. Successful builds replace the progress card with a Run App action
until the conversation closes. The generation tool
can read fixed Raspberry Pi diagnostics.
All coding providers submit builds, retries, and titles through structured
function calls. Targeted edits can apply exact replacements to saved files.
App Studio retries unusable outputs once for a complete package. Changes are published only
after the complete result is accepted.
See [HAT Plus app generation](docs/hat-plus-apps.md).

### Optional Hardware Daemon
- The optional local-only `whisplay-daemon` service now lives in the separate `Whisplay` driver repository, not in this repo.
- IPC transport: Unix domain socket, fixed default path `/tmp/whisplay-daemon.sock`
- Protocol: line-delimited JSON with `version: 1`
- Core commands expected by this repo: `health.ping`, `app.register`, `app.list`, `app.launch`, `app.focus.acquire`, `app.focus.release`, `framebuffer.acquire`, `events.subscribe`
- `python/chatbot-ui.py` performs daemon auto-detection/adaptation through `python/whisplay_client.py`, maps the shared RGB565 framebuffer directly when foregrounded, and falls back to the legacy embedded `python/whisplay.py` board path when the daemon is unavailable
- The daemon owns the button globally and reserves 4 rapid clicks as app-exit gesture; foreground apps receive normal press/release events only while focused
- The framebuffer support is userspace shared-memory/mmap handoff; it does not create a real `/dev/fb*` kernel device

### Display Update Format
```typescript
display({
  status: "listening" | "thinking" | "answering",
  emoji: "🤔",
  text: "Display text",
  RGB: "#ff6800",        // LED color
  brightness: 100,        // Backlight level
  scroll_speed: 3,        // Text scroll speed
  scroll_sync: {          // Sync scroll with TTS
    char_end: 50,
    duration_ms: 2000
  },
  battery_level: 85,
  battery_color: "#34d351",
  image: "/path/to/image.png"
});
```

## State Machine

The chat flow uses a finite state machine (`src/core/chat-flow/stateMachine.ts`):

| State | Description |
|-------|-------------|
| `sleep` | Idle, waiting for button press or wake word |
| `wake_listening` | Automatic speech detection initiated by wake word or a button press |
| `listening` | Button pressed, recording audio |
| `recognizing` | ASR processing |
| `thinking` | LLM generating response |
| `answering` | TTS playing response |
| `camera_mode` | Camera preview active |
| `external_answer` | IM bridge receiving external message |

State transitions are triggered by button events, wake word detection, or completion of async operations.

`AUTO_LISTENING_ENABLED=true` routes a button press through the wake-word
conversation flow. A press during automatic capture cancels the current recording,
and a press during recognition or answering starts a new automatic capture.
The previous recorder or player releases ALSA before a new capture starts.
The Hat Plus Settings switch updates the running flow and saves only
`AUTO_LISTENING_ENABLED` in `.env`. Automatic endpointing still uses the existing
silence settings. Button-started sessions match `AUTO_LISTENING_END_KEYWORDS`
against the final transcript case-insensitively. Wake-word sessions use
`WAKE_WORD_END_KEYWORDS` and end after the final reply.

### Zipformer ASR

`ASR_SERVER=zipformer` uses sherpa-onnx for offline speech recognition. Local
ALSA capture streams PCM to a private Unix socket and shows interim subtitles
in push-to-talk and automatic listening. The same host reads complete recordings
for browser audio and streaming fallback. Model and Python paths are configurable in `.env`.
For automatic listening, the stream can also request a graceful recorder stop
after decoded speech and the configured trailing pause, even if the SoX
amplitude threshold is held open by steady noise.

### EAI182X-M2 speech

`TTS_SERVER=eai182x` defaults to English VITS LJSpeech. The provider runs the
RKNN3 VITS CLI with its two model and weight pairs and returns its WAV for
playback. The VITS binary and model directory can be set in `.env`.
Existing Qwen3-TTS settings keep selecting the Qwen3 demo unless
`EAI182X_TTS_ENGINE=vits` is set explicitly.

ASR and VITS can keep their models resident with `EAI182X_ASR_RESIDENT=true`
and `EAI182X_TTS_RESIDENT=true` and binaries built with the SDK patch in
`scripts/eai182x-speech-workers.patch`. Whisplay starts the workers in order,
serializes their requests, and starts a fresh worker on the next request after
a failure that terminates the process.

## Testing Strategy

### Unit Testing
- Currently minimal test coverage (`npm test` returns placeholder)
- Test scripts in `python/test/` for hardware validation

### Integration Testing
```bash
# Test hardware components
python3 python/test/led.py      # RGB LED test
python3 python/test/key.py      # Button test
python3 python/test/socket-test.py  # Socket communication test
# The daemon test client now lives in the separate Whisplay repo:
# python3 ../Whisplay/example/whisplay_daemon_client.py ping

# Test VLM multi-turn
python3 python/test/test_vlm_multiturn.py
```

### Web Display for Development
Enable web-based display simulation without physical hardware:
```bash
# .env
WHISPLAY_WEB_ENABLED=true
WHISPLAY_WEB_PORT=17880
WEB_AUDIO_ENABLED=true      # Use browser mic/speaker
WEB_CAMERA_ENABLED=true     # Use browser camera
```

## Deployment Process

### Systemd Service Setup
```bash
# Install and enable auto-start
bash startup.sh
# or
whisplay service install

# Service file location: /etc/systemd/system/chatbot.service
# If whisplay-daemon.service is running, startup.sh registers the chatbot,
# enables daemon-managed boot autostart, and requests an immediate launch.
# If the daemon unit exists but is unavailable, startup.sh asks the user to start it.
# Logs: ~/whisplay-ai-chatbot/chatbot.log

# View logs
tail -f chatbot.log
sudo journalctl -u chatbot.service -f
```

`whisplay update` uses the same Node.js runtime for dependency installation and
the build. It installs Node.js 22 with nvm when the active runtime is older and
no local Node.js 22 is available. ARMv6 installations use the Node.js community
binary mirror. The service launcher selects the installed runtime on its next
start, including when an older service unit still includes Node.js 20 on PATH.

### Docker Services (Optional)
For local AI services without cloud dependencies:
```bash
cd docker
docker-compose up -d  # Starts Ollama, faster-whisper, piper-http
```

### Environment Upgrade
When `.env.template` changes:
```bash
whisplay upgrade-env
# or
bash upgrade-env.sh
```

## Security Considerations

1. **API Keys**: Store all API keys in `.env` file only; never commit to git
2. **Plugin Isolation**: Plugins receive scoped environment via `ctx.env`; cannot access other plugins' `.env` files
3. **Network**: HTTP proxy support via `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` environment variables
4. **Local Services**: Ollama and local speech services bind to localhost by default
5. **File Permissions**: Service runs as user with `audio`, `video`, `gpio` groups

## Common Development Tasks

### Adding a New AI Provider
1. Create provider files in `src/cloud-api/<provider>/`
2. Implement interface from `src/cloud-api/interface.ts`
3. Add to `src/cloud-api/server.ts` dispatcher
4. Add type definitions to `src/type/index.ts`
5. Document in `.env.template`

For model catalogs with a `data` array, use `fetchModelCatalog` and pass the
selected model's window to the shared context-window resolver. It caches
successful limits and retries discovery after a temporary fallback. Direct
tool replies use `stimulateStreamResponse` to deliver incremental text.

### Chatbot-managed local speech services

Faster Whisper and Piper HTTP can use dedicated Python environments through
`FASTER_WHISPER_PYTHON_PATH` and `PIPER_HTTP_PYTHON_PATH`. For an Offline Plus
image with Chatbot-managed speech, bind both services to loopback, select their
models in `.env`, and leave the old ASR and TTS systemd units disabled. The desktop
launcher can wait for the standalone Ollama service before starting Chatbot.

### Agent Mesh

An opt-in MCP plugin exposes configured remote tools to function-calling
providers. The `agent-mesh-inference` provider reuses OpenAI-compatible
streaming, and `agent-mesh-a2a` calls a configured A2A 0.3 JSON-RPC agent.
Both use a separately installed local Agent Mesh node and support in-memory
conversation switching from the list button next to Hat Plus Settings. Remote requests share the
active voice turn's cancellation signal. See [Agent Mesh setup](docs/agent-mesh.md).

### Adding a New Tool for LLM
1. Define tool schema in `src/config/llm-tools.ts`
2. Implement handler function
3. Or create `llm-tools` plugin for third-party tools

### Web Search
The chatbot supports web search functionality via multiple providers:

**Supported Providers:**
| Provider | API Key Required | Features |
|----------|------------------|----------|
| Tavily | `TAVILY_API_KEY` | AI-optimized search, recommended |
| Keenable | `KEENABLE_API_KEY` | Web search API for agents (no image search) |
| TinyFish | `TINYFISH_API_KEY` + `WEB_SEARCH_PROVIDER=tinyfish` | Ranked web results with snippets (no image search) |
| SearchApi | `SEARCHAPI_API_KEY` + `WEB_SEARCH_PROVIDER=searchapi` | Google Search results (no image search) |
| Parallel | none (set `WEB_SEARCH_PROVIDER=parallel`) | Sends `webSearch` queries to Parallel over MCP without uvx (no image search) |
| WebRouter | none (needs uv) | Keyless search through the WebRouter CLI, run with no keys in its environment (no image search) |
| SerpAPI | `SERP_API_KEY` | Google Search results |
| Bing | `BING_SEARCH_API_KEY` | Microsoft Bing Search |
| Google | `GOOGLE_SEARCH_API_KEY` + `GOOGLE_SEARCH_CX` | Custom Search API, optional `GOOGLE_SEARCH_BASE_URL` |
| DeepSeek | `DEEPSEEK_SEARCH_API_KEY` or `DEEPSEEK_API_KEY` | DeepSeek Search and Fetch APIs |

**Configuration:**
```bash
# Enable web search
WEB_SEARCH_ENABLED=true

# Select provider (default: tavily; keenable if KEENABLE_API_KEY is set and TAVILY_API_KEY is not)
WEB_SEARCH_PROVIDER=tavily

# Optional: max results (default: 5)
WEB_SEARCH_MAX_RESULTS=5

# Optional: enable image search
WEB_SEARCH_INCLUDE_IMAGES=false
```

Google's Custom Search JSON API is closed to new customers and shuts down on January 1, 2027. `GOOGLE_SEARCH_BASE_URL` points the Google provider and the `search_type=sites` path at any service that accepts the same request format; when it is unset, the Google endpoints are used as before.

**Usage:** Once enabled, LLM automatically uses `webSearch` tool when users ask about current events, news, or time-sensitive information.

### OpenAI speech

OpenAI voice models starting with `gpt-realtime` use a Realtime WebSocket
per utterance and return 24 kHz mono WAV. Other voice models keep the
Speech API MP3 path. Use `openaiSpeechConfig()` for both the plugin format
and synthesis so playback matches the selected model.

### DeepSeek
Set `LLM_SERVER`, `ASR_SERVER`, `TTS_SERVER`, or `VISION_SERVER` to
`deepseek` to use the matching DeepSeek service. The native LLM integration
defaults to the stateless Responses API and preserves reasoning and server-tool
items across turns. Chat Completions remains available through
`DEEPSEEK_API_MODE=chat-completions`. Native model-managed web search and URL
reading are opt-in through `DEEPSEEK_ENABLE_WEB_SEARCH` and
`DEEPSEEK_ENABLE_URL_READING`; the standalone Search/Fetch APIs use
`WEB_SEARCH_PROVIDER=deepseek`.

### Modifying UI/Display
1. Python rendering: `python/chatbot-ui.py` (RenderThread class)
2. Status icons: `python/status-bar-icon/` directory
3. Node.js controller: `src/device/display.ts`

### Troubleshooting
- **Audio issues**: Check `amixer` output, verify WM8960 driver loaded
- **Display not updating**: Check socket connection on port 12345
- **GPIO errors**: Verify user in `gpio` group, check platform detection
- **Build errors**: Run `whisplay update` to install or select Node.js 22 and rebuild

## Data Directories

| Directory | Purpose | Cleanup |
|-----------|---------|---------|
| `data/recordings/` | Audio recordings | Auto-clean on start if configured |
| `data/images/` | Generated images | Manual cleanup |
| `data/knowledge/` | RAG document storage | Manual cleanup |
| `data/db/` | Qdrant vector database | Manual cleanup |

Set `CLEAN_DATA_FOLDER_ON_START=true` in `.env` to clear recordings on startup.

---

## Resources

- **Project Wiki**: https://github.com/PiSugar/whisplay-ai-chatbot/wiki
- **Hardware Docs**: https://docs.pisugar.com/
- **Discord**: https://discord.gg/NMpCMP8RS8
- **License**: GPL-3.0

## Luckfox Lyra Zero W installation

Host entry points use `scripts/luckfox-platform.sh` to identify the stock Buildroot board. `packaging/luckfox/build-bundle.sh` prepares the ARMv7 userspace and builds the app on a Docker host. The installer registers the chatbot with the host daemon, and `scripts/luckfox-chroot.sh` runs it inside Debian with access to the daemon socket and audio devices. See [the installation guide](docs/luckfox.md).

Luckfox CLI updates run on the Buildroot host and apply a staged ARMv7 bundle. Runtime CLI commands enter Debian via the launcher. Luckfox service controls use the daemon socket and wait for the old process to exit before restarting.

Fresh Luckfox source installs consume the ARMv7 archive and SHA-256 asset generated by the tag release workflow. Updates share the same downloader and can also use an offline bundle.

Luckfox HAT+ uses the kernel whisplay-button input device and sysfs RGB LEDs. Its setup guide selects `WHISPLAY_HAT_PLUS_UI=lvgl` for native DRM/KMS rendering and Goodix touch; the application default remains `web`. The boot launcher sets `WHISPLAY_HAT_PLUS_EXTERNAL_KIOSK=true` and branches between native startup and the optional Xorg/Chromium kiosk. Setup examples are in `docs/luckfox-kiosk/` and `docs/luckfox-hat-plus.md`.

The LVGL frontend uses `python/hat-plus-lvgl.py` for host protocols and measured
Web layout coordinates, and `native/whisplay-plus-lvgl/main.c` for rendering,
DRM rotation, touch tracking, page drag/settle animation and keyboard avoidance.
App icons are cached PNGs so embedded font coverage does not affect symbols.
`python/lvgl_text.py` lays out chat text with the bundled SVG emoji, including
ZWJ, skin-tone, flag and keycap sequences. It draws Web-colored user/assistant
bubbles into temporary PNGs; native image patches update streamed messages
without rebuilding the page and preserve scroll position away from the bottom.
Settings and conversation-list vertical scrolling never dismisses their panel.
App Studio generates HTML in both interfaces. With the Chromium runtime
installed, LVGL starts Chromium in the background by default. Set
`WHISPLAY_HAT_PLUS_CHROMIUM_PREWARM=false` in `.env` to start it on the first
HTML app open. A left-edge swipe reveals the running app’s exit mask and
bottom-left Exit button, and Chromium stays available for later apps.
On Lyra, `WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT=true` opts LVGL prewarm
into the separate Debian kiosk's CRIU launcher. The source default is false.
Checkpoint-capable Whisplay Lyra images enable it. The helper captures only a
blank browser with a virtual display and checks for an actual repaint before Ready.
The Luckfox bundle compiles `packaging/lyra/chromium/clock.c` against ARMhf
glibc for both time ABIs. The helper records monotonic time at dump completion
and sets the read-only offset mapping before restore. Only the checkpoint
Chromium tree receives LD_PRELOAD. Keep ordinary prewarming independent.
The kiosk session tracks its own Xorg and session IDs for service shutdown.
On reopening the touch device, seed both axes from evdev because unchanged
coordinates may be omitted from the first gesture after a VT switch.
It uses weaker isolation than the standard Chromium sandbox and only relays
the local app port on demand. Preserve the fallback and security warning in
`docs/luckfox-hat-plus.md` when editing this path.

Settings displays the interface mode read-only; change `.env` and restart to switch.

The Buildroot clock service example `docs/luckfox-kiosk/S98whisplay-time` uses rdate with NIST fallback, retries until networking is available, and synchronizes hourly to keep TLS certificates and cloud request signatures valid.

Lyra images include the UVC host driver. A Buildroot udev rule maps the primary UVC video node to `/dev/whisplay-usb-camera` for the chatbot preview and shutter.
The LVGL camera screen reads each newly published preview JPEG directly using its native JPEG decoder. USB preview defaults to a 100 ms frame interval.
On HAT+ the shutter pauses preview updates while capture is pending. The saved JPEG stays on screen for two seconds, and the attachment indicator follows the pending photo in Chat.
HAT+ Web and LVGL USB camera previews share a clockwise rotation control. The host serializes quarter-turns, applies the angle to the camera daemon, and saves `USB_CAMERA_ROTATION` in the chatbot configuration.
