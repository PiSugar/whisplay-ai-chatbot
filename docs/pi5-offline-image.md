# Pi 5 Offline image setup

Both images require a Raspberry Pi 5 and are configured for local voice chat from first boot. Choose the archive for your HAT. [Release assets](https://github.com/PiSugar/whisplay-ai-chatbot/releases/latest)

| Hardware | Image archive |
| --- | --- |
| Whisplay HAT (SPI LCD) | `whisplay-pi5-offline.img.gz` |
| Whisplay HAT+ (MIPI DSI touchscreen) | `whisplay-pi5-offline-plus.img.gz` |

## Flash and start

1. Download the matching archive and its `.sha256` file from the same release. Verify the checksum and extract the `.img` file. If the release lists numbered parts, download all parts and both checksum files and follow the instructions to verify, join, and extract the image. [Split image download guide](split-image-downloads.md)
2. In Raspberry Pi Imager, choose **Use custom** and select the extracted `.img`. Write it to your microSD card. [Raspberry Pi Imager](https://www.raspberrypi.com/software/)
3. With the Pi powered off, connect the HAT and its display, insert the card, and power on. Allow the first boot to finish expanding the filesystem. For HAT+, follow the DSI ribbon connection instructions. [Whisplay Plus hardware guide](https://github.com/PiSugar/whisplay-plus#install)

### Whisplay HAT

The Whisplay daemon starts **AI Chatbot** at boot. To reopen it, select **AI Chatbot** in the Whisplay launcher.

### Whisplay HAT+

The fullscreen **Whisplay AI Chatbot** opens at Raspberry Pi OS Desktop login. To reopen it, use the desktop shortcut or the **Whisplay AI Chatbot** entry in the applications menu. [Touchscreen controls](../README.md#whisplay-plus-quick-start)

## Start a conversation

When the chatbot shows its idle screen, hold the physical button, speak in English, and release to send. On HAT+, you can also hold the on-screen microphone button. Both images respond to “Hey Jarvis” for hands-free listening.

## Bundled models

Both images use Faster Whisper `tiny` for English speech recognition, Ollama with Gemma `gemma4:e2b` for chat, Piper `en_US-amy-medium` for speech synthesis, and openWakeWord `hey_jarvis`. Gemma thinking defaults to off. The bundled voice chat runs without an internet connection or API keys.

## Troubleshooting

The launcher waits for Ollama before starting the chatbot. If the app fails to open, check `systemctl status ollama` from a terminal. On Whisplay HAT, also check `systemctl status whisplay-daemon`. For speech or chat errors, check `~/whisplay-ai-chatbot/chatbot.log`. The chatbot starts its own Faster Whisper and Piper servers.
