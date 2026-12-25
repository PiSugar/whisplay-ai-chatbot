# Local voice controls

Build the chatbot, then copy the example from the project root.

```sh
mkdir -p plugins
cp -R examples/local-device-control/device-status plugins/
```

Set `LOCAL_DEVICE_COMMANDS_ENABLED=true` in .env and restart. Keep your current
model and speech providers. Try “Wi-Fi status”, “device status”, “brightness
30%”, “volume 40%” or “louder”. Commands are matched on completed speech
recognition before model routing. Typed messages and model tool calls cannot
invoke the plugin. ASR and speech synthesis can still use cloud providers.
Spoken status replies may include the network name.

Wi-Fi uses NetworkManager, temperature uses vcgencmd, battery uses PiSugar
Server, and volume uses the existing ALSA controls. Conversation brightness
and the last voice-set volume are stored in the user's home directory.
Camera mode stays at 100%. Actual backlight support depends on the display.

## Optional shutdown

Only enable `LOCAL_VOICE_SHUTDOWN=true` on a trusted device. Anyone whose
speech reaches the recognizer (including through a connected browser
microphone) could issue these commands. Voice confirmation does not verify
identity. This requires existing permission to run sudo -n /usr/bin/systemctl
poweroff. The plugin makes no changes to system privileges.

Say “power off”, then “confirm shutdown” in a new turn within 60 seconds.
Say “cancel shutdown” before the 12-second countdown expires to cancel.
Other speech clears an unconfirmed request. Test with cancellation first.

Copy languages.local.example.json to languages.local.json beside the installed
plugin to customize shutdown phrases and replies. See languages.default.json
for English, Chinese and Japanese examples and optional status query phrases.
Brightness and volume use separate phrase matchers.
