# Local Whisplay device control

Two optional external plugins add local status queries and confirmed shutdown to a Whisplay AI Chatbot using OpenAI. They use the existing plugin loader and use the existing local-command hook. The speaker controls reuse the built-in ALSA mixer utility.

## Install on an existing Whisplay

From the root of the chatbot installation, copy the plugin directories into its local `plugins` directory:

```sh
mkdir -p plugins
cp -a examples/local-device-control/device-status plugins/
cp -a examples/local-device-control/device-openai plugins/
```

The status plugin is discovered automatically. On a chatbot build with the shared local-command hook, enable shutdown while keeping any existing `LLM_SERVER` selection:

```env
LOCAL_DEVICE_COMMANDS_ENABLED=true
```

The chatbot handles matched local commands before sending a user turn to the selected model, including the Whisplay IM bridge. Device-status questions remain available as shared function calls for models that support tool calling. Explicit local shortcuts such as `Wi-Fi status` and `device status` also work with models without function calling. The optional `queries` entries in a language pack define the phrases and localized responses for these shortcuts.

For older builds without the shared local-command hook, use the original OpenAI wrapper instead:

```env
LLM_SERVER=device-openai
```

Keep the existing OpenAI API key, provider model, ASR and TTS settings. The `device-openai` plugin delegates ordinary conversations to the installed OpenAI provider. The settings used in the hardware test included `OPENAI_LLM_MODEL=gpt-6.1-terra`, `OPENAI_API_MODE=responses`, `OPENAI_ASR_MODEL=gpt-transcribe` and `WEB_SEARCH_ENABLED=true`.

Restart using `whisplay service restart`.

## Device queries

The model can use read-only tools:

- `get_wifi_status` reads the connected Wi-Fi network, signal strength and local IPv4 addresses using NetworkManager. It does not scan for new networks or modify network configuration.
- `get_device_status` reads the PiSugar battery level from its local Unix socket, Raspberry Pi CPU temperature, hostname, uptime and free memory. Unavailable measurements are returned as null.
- `get_shutdown_commands` lists the active request, confirmation and cancellation phrases in each configured language when the local shutdown provider is enabled. It does not execute any command.

On a chatbot that includes `brightness-settings`, three additional tools read, set and adjust conversation brightness. Natural requests like “set brightness to 80%” or “make it dimmer” can use these tools. Explicit voice shortcuts also support numeric percentages and relative brightness without model function calling. The `WHISPLAY_IDLE_BRIGHTNESS` setting is independent; camera mode always uses 100%. Conversation brightness persists in the user's local display settings file.

Speaker volume can be queried or adjusted by voice, including “set the volume to 30 percent”, “louder”, and “quieter”. Relative requests change the volume by ten percentage points; the range is 0–100. The configured mixer is reused and the resulting setting is saved locally.

These return structured data that the conversational model can explain in the user's language. Requested device status is included in the conversation with the configured model provider. They do not read stored Wi-Fi passwords or API keys.

## Shutdown by voice

The local conversation wrapper accepts these exact standalone commands. Hold the physical button to speak each phrase separately.

The bundled language packs include English, Chinese and Japanese. The English phrases are `shut down`, `confirm shutdown` and `cancel shutdown`. Localized equivalents are defined in the language configuration files.

The separate confirmation expires after one minute. Other ordinary speech clears a pending request. After confirmation, the shutdown is scheduled for twelve seconds later, during which the cancellation phrase can still stop it. A real shutdown requires physical access to turn the Pi back on.

The shutdown action is handled locally from the direct user message, outside model tool execution. It invokes only the fixed command `/usr/bin/sudo -n /usr/bin/systemctl poweroff` and requires the service account already to have permission to run that command without prompting. No additional sudo permissions are installed by these plugins.

### Customize the language and phrases

The bundled `languages.default.json` contains Chinese, English and Japanese. To add a language or change its commands, copy the editable Spanish example:

```sh
cp plugins/device-openai/languages.local.example.json plugins/device-openai/languages.local.json
```

Edit `languages.local.json`. Each entry in `languages` includes lists of `request`, `confirm` and `cancel` commands, plus five spoken replies. Multiple phrases can perform the same action. The first phrase for each action is the one used in the spoken instructions. The placeholders `{request}`, `{confirm}` and `{cancel}` insert the corresponding phrase in a reply.

With `includeDefaults: true` (the default), new languages are added to the bundled languages. An entry with an existing language code replaces that complete language pack. Set `includeDefaults: false` to enable only your own language packs. Restart the chatbot after editing the file. Keep `languages.local.json` when upgrading the plugin.

Request, confirmation and cancellation phrases must be different after normalization. Ambiguous or incomplete configurations disable local voice shutdown while allowing normal OpenAI chat and local status queries to continue. The local command guide reports the active phrases after restart, so the assistant can explain how to use your chosen language.

To use status queries without enabling local shutdown, install only `device-status` and retain `LLM_SERVER=openai`.

## Validation

```sh
node --test examples/local-device-control/test/power.test.js
```

The tests cover separately requesting and confirming shutdown, unrelated utterances, expiration, cancellation, custom languages, phrase normalization, configuration merging and validation, the read-only command guide, and local command activation with different provider selections. Poweroff tests inject a mock function and timer without actually turning off the test host.

Tested on an original Whisplay HAT with Raspberry Pi Zero 2 W and chatbot v2.1.9 (`509b4462069a1166d59d3192b892b97a4818bac4`). The live voice assistant correctly answered Wi-Fi and uptime queries from local data and returned the shutdown confirmation prompt. The actual poweroff action was not triggered during this test.

The custom-language update passed all nine automated tests on that Pi. A live voice test used a local English override (`prepare to power off`, `confirm power off`, `cancel power off`), loaded alongside the Spanish example and the original languages. The device spoke the custom confirmation prompt, the read-only guide returned the active phrases, and the device recognized and spoke the cancellation response. One misrecognized cancellation attempt cleared the pending request without entering the shutdown countdown. The actual poweroff action was deliberately left to the simulated tests.

The provider-independent command handler was tested with simulated OpenAI, Gemini, Anthropic, Ollama, test and Whisplay IM selections. The equivalent changes were installed on the earlier Pi build using its actual OpenAI provider; other cloud accounts were not used. On the original HAT, live voice requests changed conversation brightness to 50%, 100% and 30%. The next listening turn retained the selected conversation setting, idle remained at 10%, and the physical camera opened at 100%, captured a photo and returned to 10% before the next listening turn restored 30%. The separate native GPIO PWM driver change used for stable dimming is device-specific and is not included in these chatbot plugins.

## Tested classic HAT profile

These optional settings reproduce the device behavior on the tested Raspberry Pi Zero 2 W while keeping other camera backends on their existing defaults:

```dotenv
LOCAL_DEVICE_COMMANDS_ENABLED=true
WHISPLAY_EXTENDED_BUTTON_TIMING=true
WHISPLAY_CAMERA_HIGH_QUALITY=true
WHISPLAY_IDLE_BRIGHTNESS=10
WHISPLAY_IDLE_LED_OFF=true
WHISPLAY_ACTIVE_BRIGHTNESS=100
```

The high-quality CSI profile uses a 640 × 360 preview targeting roughly 15 frames per second and a separate 2304 × 1296 still configuration. It uses autofocus and short-exposure support when the camera exposes these controls. The physical shutter is asynchronous, a known failure returns to idle immediately, and an unanswered shutter expires after six seconds. Two rapid additional clicks cancel a pending capture. A capture acknowledgement is associated with its requested image path.

Other CSI cameras retain their existing default preview-sized capture configuration unless the high-quality profile is enabled. USB camera resolution and rotation settings are preserved. The camera is released after the last stream closes.

The separate driver event-queue and PWM experiments in `examples/native-backlight-pwm/` are optional companion changes for the matching original Whisplay driver version.
