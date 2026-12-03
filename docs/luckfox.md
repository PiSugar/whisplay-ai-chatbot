# Luckfox Lyra Zero W

Use the stock Lyra Zero W Buildroot image with the Whisplay driver and daemon installed and running. The board needs Bash, root access and space under `/opt` for the application and Debian runtime.

From a fresh chatbot checkout, run `bash install_dependencies.sh` as root. The installer downloads the complete release and verifies its SHA-256 before applying it to the project directory. Use a clean checkout. The board needs HTTPS access, trusted CA certificates and a correct system clock. The default is the latest stable release, or the exact checked-out version tag when Git is available. Set `WHISPLAY_RELEASE_TAG=vX.Y.Z` to select a particular published version.

For offline installation, download `whisplay-ai-chatbot-luckfox.tar.gz` and its `.sha256` file from the [tagged release](https://github.com/PiSugar/whisplay-ai-chatbot/releases). Verify the download with `sha256sum -c whisplay-ai-chatbot-luckfox.tar.gz.sha256`.

To build from source instead, on a computer with Git, Bash, curl and Docker capable of running `linux/arm/v7` containers, run this from the chatbot checkout:

```bash
bash packaging/luckfox/build-bundle.sh
```

The bundle includes Node.js 22, Debian Bookworm audio and Python dependencies, fonts and the compiled chatbot. The build host needs internet access. Transfer the archive to the board, for example with `adb push whisplay-ai-chatbot-luckfox.tar.gz /opt/`. In a root shell on the board, run:

```bash
cd /opt
tar xzf whisplay-ai-chatbot-luckfox.tar.gz
cd whisplay-ai-chatbot
bash install_dependencies.sh
```

The installer checks the device-tree model and OS, verifies the bundled runtime, and registers **AI Chatbot** in the Whisplay menu. Re-running the installer reuses the verified runtime for that bundle. A fresh installation uses the template's test providers and SPI display setting. Existing `.env` settings are preserved.

Select **AI Chatbot** in the menu to launch it. Hold the main button, speak and release to test the recording flow. For real providers, run `bash bin/whisplay configure` in the project directory. Menu launches write to `chatbot.log`. To enable daemon autostart explicitly, run `bash startup.sh`.

## Updates and service management

Run `whisplay update` as root to download and verify the latest stable release. If `whisplay-ai-chatbot-luckfox.tar.gz` is present alongside the installed project, the updater uses that local bundle first. You can also pass the archive path, for example `whisplay update /opt/chatbot-next.tar.gz`. Allow free space for unpacking the bundle and installing its runtime. Use a bundle you built or trust.

The updater verifies the runtime before stopping the chatbot, replaces the application and compiled dependencies, and preserves local settings, plugins, knowledge and history. If the installer fails, the updater restores the previous application files and runtime link. An app running before the update is launched again.

Use `whisplay service status|start|stop|restart` for the daemon menu app and `whisplay service enable|disable` for autostart. The daemon has no menu removal API. Configuration, environment upgrades, knowledge indexing and plugin commands use the bundled Debian runtime.
