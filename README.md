# Whisplay-AI-Chatbot

<img src="https://docs.pisugar.com/img/whisplay_logo@4x-8.png" alt="Whisplay AI Chatbot" width="200" />

[![Discord](https://img.shields.io/discord/1483017948305297501?logo=discord&logoColor=white&label=Discord&color=5865F2)](https://discord.gg/NMpCMP8RS8)

This is a pocket-sized AI chatbot device built using a Raspberry Pi Zero 2w / 5. Just press the button, speak, and it talks back—like a futuristic walkie-talkie with a mind of its own.

Test Video Playlist:
[https://www.youtube.com/watch?v=lOVA0Gui-4Q](https://www.youtube.com/playlist?list=PLpTS9YM-tG_mW5H7Xs2EO0qvlAI-Jm1e_)

Tutorial:
[https://www.youtube.com/watch?v=Nwu2DruSuyI](https://www.youtube.com/watch?v=Nwu2DruSuyI)

Tutorial (offline version build on RPi 5):

[https://youtu.be/kFmhSTh167U](https://youtu.be/kFmhSTh167U)

[https://youtu.be/QNbHdJUW6z8](https://youtu.be/QNbHdJUW6z8)

[https://youtu.be/xGzvFzdBAwc](https://youtu.be/xGzvFzdBAwc)


## Hardware

- Raspberry Pi zero 2w (Recommand RRi 5, 8G RAM for offline build)
- PiSugar Whisplay HAT (SPI LCD) or Whisplay HAT+ (MIPI DSI touchscreen), with on-board speaker and microphone
- PiSugar 3 1200mAh (Plus version 5000mAh for RPi 5)

## Pre-build Image

GitHub Actions builds four images for each version tag. Choose the image that matches your HAT and whether you want bundled offline models. [Release assets](https://github.com/PiSugar/whisplay-ai-chatbot/releases/latest)

| HAT | Basic | Pi 5 Offline |
| --- | --- | --- |
| Whisplay HAT (SPI LCD) | `whisplay-basic.img.xz` · [Setup](docs/basic-image.md) | `whisplay-pi5-offline.img.gz` · [Setup](docs/pi5-offline-image.md) |
| Whisplay HAT+ (MIPI DSI touchscreen) | `whisplay-basic-plus.img.xz` · [Setup](docs/basic-image.md) | `whisplay-pi5-offline-plus.img.gz` · [Setup](docs/pi5-offline-image.md) |

The Pi 5 Offline images require a Raspberry Pi 5 and bundle models for local speech recognition, chat, and speech synthesis.

If the release lists numbered parts for your image, download every part and verify and join them before flashing. [Split image download guide](docs/split-image-downloads.md)

## Drivers

If you are setting up the chatbot on your own Raspberry Pi OS installation, install the driver for your board first.

- **Whisplay HAT (SPI LCD)** requires the [Whisplay HAT driver](https://github.com/PiSugar/Whisplay).
- **Whisplay HAT+ (MIPI DSI touchscreen)** requires 64-bit Raspberry Pi OS Desktop and the [Whisplay Plus driver](https://github.com/PiSugar/whisplay-plus#install).

## Installation Steps

On a **Luckfox Lyra Zero W running Buildroot**, run `bash install_dependencies.sh` as root from the chatbot checkout. The installer downloads and verifies the ARMv7 bundle from GitHub Releases. Use `whisplay update [bundle.tar.gz]` for subsequent updates. See [Luckfox installation and updates](docs/luckfox.md). For Raspberry Pi, follow the steps below.

1. Clone the repository:
   ```bash
   git clone https://github.com/PiSugar/whisplay-ai-chatbot.git
   cd whisplay-ai-chatbot
   ```
2. Install dependencies:
   ```bash
   bash install_dependencies.sh
   source ~/.bashrc
   ```
   The installer uses Node.js 22 or later and installs Node.js 22 if needed.
   On an existing installation, `whisplay update` also upgrades Node.js before
   installing dependencies and building. Reload the shell configuration with
   `source ~/.bashrc`.

   **Custom npm registry:** All scripts respect the `NPM_REGISTRY` environment variable. If not set, the official npm registry (`https://registry.npmjs.org`) is used. To use a mirror (e.g. in China), export it before running any script:
   ```bash
   export NPM_REGISTRY="https://registry.npmmirror.com"
   bash install_dependencies.sh
   ```
   This also applies to `build.sh` and all `whisplay` CLI commands (`plugin install`, `plugin update`, `update`, etc.).

3. Configure environment variables:
   ```bash
   whisplay configure
   ```
   This command opens an interactive config wizard. If `.env` does not exist yet, it will be created automatically from `.env.template`.
   You can still use the manual method if you prefer:
   ```bash
   cp .env.template .env
   ```
4. Build the project:
   ```bash
   bash build.sh
   ```
   At build time, the project checks the memory available to the Node.js process. With less than 512 MiB available, it skips TypeScript type checking. With 512 MiB or more, or when the available memory is unknown, it runs the full type check.

5. Start the chatbot service:
   ```bash
   bash run_chatbot.sh
   ```
6. Optionally, set up the chatbot service to start on boot:
   ```bash
   bash startup.sh
   ```

   If `whisplay-daemon` is running, this registers the chatbot with the daemon,
   configures it as the daemon's boot autostart app, and launches it immediately.
   Otherwise, the script installs the legacy standalone `chatbot.service`.
   Keep the graphical desktop enabled for the Whisplay HAT+ touchscreen UI. For a headless setup, the script may offer to switch to multi-user mode.
   You can find the output logs at `chatbot.log`. Running `tail -f chatbot.log` will also display the logs in real-time.

## Whisplay Plus Quick Start

The Whisplay HAT+ image sets the model in `.env` and includes a **Whisplay AI Chatbot** desktop launcher. On a manual installation, the chatbot detects HAT+ from its DSI display. You can also set the model explicitly in `.env`:

```bash
WHISPLAY_HAT_MODEL=hat-plus
```

Start the app with `bash run_chatbot.sh`. The fullscreen touchscreen UI opens automatically and is also available at `http://<raspberry-pi-ip>:17881/` by default.

- Press and hold either the physical button or the on-screen microphone button to speak, then release it to send the recording.
- A physical button press or a detected wake word wakes the display during desktop screen blanking. On an existing or manual installation, install `wtype` for labwc/Wayland (`sudo apt install wtype`) or `xdotool` for X11 (`sudo apt install xdotool`).
- Use the three-dot settings button to adjust volume and brightness or exit the app. Whisplay Plus keeps the current speaker volume when the app starts.
- If `ENABLE_CAMERA=true`, use the camera button beside Settings to open the preview. Tap the preview to focus, then use the physical button or the on-screen shutter button to take a photo.
- GPIO17 must be available for the physical button. Stop or reconfigure any other hardware service that owns GPIO17.

The default screen orientation is portrait. Run the orientation script as the desktop user (without `sudo`) to switch the display and touchscreen mapping together:

```bash
# Portrait (default)
bash scripts/set-hat-plus-orientation.sh portrait

# Landscape
bash scripts/set-hat-plus-orientation.sh landscape

# Show the current configuration
bash scripts/set-hat-plus-orientation.sh status
```

To add a launcher to the Raspberry Pi desktop:

```bash
bash scripts/install-hat-plus-desktop-shortcut.sh
```

## Camera Setup and Diagnostics

For a Raspberry Pi camera module, install Picamera2 if it is missing:

```bash
sudo apt install python3-picamera2
```

Enable the camera in `.env` (`ENABLE_CAMERA=true`). To attach the photo to the next conversation turn, also set `USE_CAPTURED_IMAGE_IN_CHAT=true` with a vision-capable chat model. Restart the chatbot with `whisplay service restart`.

If preview or capture does not work, run:

```bash
whisplay camera diagnose
```

The diagnostic reads the camera configuration, checks the selected backend and dependencies, lists detected Raspberry Pi cameras, and reports the camera daemon's most recent preview error if available. It does not start a stream, take a photo, or make a cloud request. USB cameras require `ffmpeg`, and browser camera mode depends on browser permissions.

On the original Whisplay HAT, double-click the button while idle to open the preview, then press once to take a photo. On HAT+, use the on-screen camera button. When diagnostics pass, test the preview and shutter to verify actual capture.

## Build After Code Changes

If you make changes to the node code or just pull the new code from this repository, you need to rebuild the project. You can do this by running:

```bash
bash build.sh
```

If If you encounter `ModuleNotFoundError` or there's new third-party libraries to the python code, please run the following command to update the dependencies for python:
```
cd python
pip install -r requirements.txt --break-system-packages
```

The env template may be updated from time to time. If you want to upgrade your existing `.env` file based on the latest `.env.template`, you can run the following command:

```bash
bash upgrade-env.sh
```

## Update Environment Variables

The recommended way to update environment variables is:

```bash
whisplay configure
```

This lets you manage `.env` by category and will create the file automatically if it is missing.

You can also edit `.env` directly if you prefer. After making changes, please restart the chatbot service with:

```bash
sudo systemctl restart chatbot.service
```

### OpenAI models

Set `OPENAI_API_KEY` in `.env` when using OpenAI. The defaults are

```dotenv
OPENAI_LLM_MODEL=gpt-6-luna
OPENAI_ASR_MODEL=gpt-transcribe
OPENAI_VOICE_MODEL=gpt-realtime-2.1-mini
OPENAI_VOICE_TYPE=marin
```

Vision follows the chat model unless you set `OPENAI_VISION_MODEL`.
When upgrading an official OpenAI setup, remove old model overrides and
both voice settings (including `nova`) to use these defaults, then restart.
See [OpenAI's retirement schedule](https://developers.openai.com/api/docs/deprecations).

Models starting with `gpt-realtime` require WebSocket access to the Realtime API.
For an OpenAI-compatible relay, set `OPENAI_API_BASE_URL` and the model IDs
and voice supported by your relay. Other voice model IDs use `/audio/speech`
with MP3 output and default to `nova`.

## More Features

**[Wake Word](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Wakeword)** for hands-free interaction.

**[Image Generation](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Image-Generation)** for generating images from text prompts.

**[Battery Level Display](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Battery-Level-Display)** for installation instructions.

**[Data Folder](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Data-Folder)** for details on sub-folder layout and cleanup options.

### Auto Listening

Set `AUTO_LISTENING_ENABLED=true` in `.env`, or use **AI Features → Auto Listening**
in `whisplay configure`, then restart the chatbot. On Whisplay Plus, change
**Settings → Auto Listening** to apply and save the setting immediately. A single press starts automatic
listening and speech ends after a pause. Press again while listening to cancel,
or press during recognition or playback to start listening again. The button and
wake word share the automatic recording and conversation timeouts. Under **AI Features → Auto Listening**,
set `AUTO_LISTENING_END_KEYWORDS` to a comma-separated list of phrases that return
a button-started session to standby after recognition, regardless of letter case.
The defaults are `byebye,goodbye,bye for now,stop,all done,end conversation`.
Wake-word sessions use `WAKE_WORD_END_KEYWORDS`. With Auto Listening
enabled, use the on-screen camera control on supported displays.

## Enclosure

[Whisplay Chatbot Case for Pi02](https://github.com/PiSugar/suit-cases/tree/main/pisugar3-whisplay-chatbot)

[Whisplay Chatbot Case (FDM) for Pi02](https://github.com/PiSugar/suit-cases/tree/main/pisugar3-whisplay-chatbot-fdm)

[Whisplay Chatbot Case (FDM) for Pi5](https://github.com/PiSugar/suit-cases/tree/main/pi5-whisplay-chatbot)

[Whisplay Chatbot Case (FDM) for Pi5 & LLM8850](https://github.com/PiSugar/suit-cases/tree/main/pi5-whisplay-chatbot-llm8850)

[Whisplay Plus Chatbot Case (FDM) for Pi5](https://github.com/PiSugar/suit-cases/tree/main/pi5-whisplay-plus-chatbot)

## AI Accelerator Card Support

[EASY EAI EAI182X-M2 offline chat, vision, ASR, and TTS](docs/eai182x-m2.md)

[LLM8850](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/LLM8850-Integration)

[Raspberry Pi AI HAT+ 2 (Hailo-10H)](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Raspberry-Pi-AI-HAT+-2)

## Goals

### Delivered

- Provide ready-to-flash Basic and Pi 5 Offline images for both Whisplay HAT and HAT+. [Image setup](docs/basic-image.md)
- Support wake-word activation and automatic listening. [Auto Listening](#auto-listening)
- Support Whisplay Plus touchscreen controls, camera capture, and switching between in-memory conversations. [Quick start](#whisplay-plus-quick-start)
- Run Whisper ASR, MeloTTS, Qwen3 text inference, Qwen3-VL vision inference, and image generation on LLM8850. [LLM8850 integration](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/LLM8850-Integration)
- Run Whisper ASR, local chat, and vision on Raspberry Pi AI HAT+ 2 (Hailo-10H). [AI HAT+ 2 setup](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Raspberry-Pi-AI-HAT+-2)
- Run offline chat, vision, ASR, and TTS on EASY EAI EAI182X-M2. [EAI182X-M2 setup](docs/eai182x-m2.md)

### Planned

- Add speaker recognition.

## Star History

<a href="https://www.star-history.com/?type=date&legend=bottom-right&repos=PiSugar%2Fwhisplay-ai-chatbot">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=PiSugar/whisplay-ai-chatbot&type=date&theme=dark&legend=bottom-right&sealed_token=qh8DsHclm3F5H5B-kVItLNLMfrQ7XvXz_FNeb-nkoWNum29wiXwfufXp9oMAOmAkM6rjclSHyqsq3VvQa3KoMw8r8UWcws67k8vP6s7eb7aBzD2g0TOThYI-OrqSd46oYQhE2jFJEntQpY9nM3sH95g1bLWeWeyUAjO3-T3uEc7cb1qfMzk_FKT7tD04" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=PiSugar/whisplay-ai-chatbot&type=date&legend=bottom-right&sealed_token=qh8DsHclm3F5H5B-kVItLNLMfrQ7XvXz_FNeb-nkoWNum29wiXwfufXp9oMAOmAkM6rjclSHyqsq3VvQa3KoMw8r8UWcws67k8vP6s7eb7aBzD2g0TOThYI-OrqSd46oYQhE2jFJEntQpY9nM3sH95g1bLWeWeyUAjO3-T3uEc7cb1qfMzk_FKT7tD04" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=PiSugar/whisplay-ai-chatbot&type=date&legend=bottom-right&sealed_token=qh8DsHclm3F5H5B-kVItLNLMfrQ7XvXz_FNeb-nkoWNum29wiXwfufXp9oMAOmAkM6rjclSHyqsq3VvQa3KoMw8r8UWcws67k8vP6s7eb7aBzD2g0TOThYI-OrqSd46oYQhE2jFJEntQpY9nM3sH95g1bLWeWeyUAjO3-T3uEc7cb1qfMzk_FKT7tD04" />
 </picture>
</a>

## License

[GPL-3.0](https://github.com/PiSugar/whisplay-ai-chatbot?tab=GPL-3.0-1-ov-file#readme)
