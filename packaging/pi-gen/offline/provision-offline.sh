#!/bin/bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export PIP_DISABLE_PIP_VERSION_CHECK=1
repo=/home/pi/whisplay-ai-chatbot
offline=/opt/whisplay-offline
models=$offline/models
ollama_version=0.40.19
ollama_model=gemma4:e2b
whisper_version=1.2.1
wakeword_version=0.6.0
python_version=3.11.14
voice=en_US-amy-medium
scratch="$(mktemp -d /var/tmp/whisplay-offline.XXXXXXXX)"
server_pid=

cleanup() {
  if [ -n "$server_pid" ]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    server_pid=
  fi
}
trap 'cleanup; rm -rf "$scratch"' EXIT

# This pi-gen revision extends the partition from the initramfs and grows ext4
# through rpi-resize.service. Leave that paired flow as the first-boot expander.
if [ -e /etc/systemd/system/whisplay-expand-rootfs.service ]; then
  systemctl disable whisplay-expand-rootfs.service
  rm -f /etc/systemd/system/whisplay-expand-rootfs.service /usr/local/sbin/whisplay-expand-rootfs
fi
systemctl is-enabled --quiet rpi-resize.service
grep -Eq '(^|[[:space:]])resize([[:space:]]|$)' /boot/firmware/cmdline.txt

as_pi() {
  runuser -u pi -- env HOME=/home/pi "$@"
}

await_http() {
  local url="$1" attempt
  for ((attempt = 1; attempt <= 120; attempt++)); do
    if curl --noproxy '*' -fsS --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    kill -0 "$server_pid" 2>/dev/null || break
    sleep 1
  done
  echo "Server did not become ready: $url" >&2
  return 1
}

apt-get install -y --no-install-recommends \
  libbz2-dev libffi-dev liblzma-dev libreadline-dev libsqlite3-dev libssl-dev \
  python3-venv zlib1g-dev zstd
install -d "$offline" "$models/piper"

# Use the same model store and account during provisioning and on the Pi.
if ! id ollama >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/ollama --shell /usr/sbin/nologin --user-group ollama
fi
install -d -o ollama -g ollama /var/lib/ollama /var/lib/ollama/models
if [ ! -x /usr/local/bin/ollama ]; then
  curl -fL --retry 3 "https://github.com/ollama/ollama/releases/download/v$ollama_version/ollama-linux-arm64.tar.zst" -o "$scratch/ollama.tar.zst"
  tar --zstd -xf "$scratch/ollama.tar.zst" -C /usr/local
  rm "$scratch/ollama.tar.zst"
fi
/usr/local/bin/ollama --version

export OLLAMA_HOST=127.0.0.1:11434
runuser -u ollama -- env OLLAMA_HOST="$OLLAMA_HOST" OLLAMA_MODELS=/var/lib/ollama/models \
  OLLAMA_NO_CLOUD=1 /usr/local/bin/ollama serve &
server_pid=$!
await_http "http://$OLLAMA_HOST/api/tags"
if ! /usr/local/bin/ollama show "$ollama_model" >/dev/null 2>&1; then
  /usr/local/bin/ollama pull "$ollama_model"
fi
/usr/local/bin/ollama show "$ollama_model"
cleanup
# Ollama creates a local identity when it starts. Generate a new one on the Pi.
rm -rf /var/lib/ollama/.ollama
systemctl enable ollama.service

python3 -m venv "$offline/asr"
# PyAV 19 removed the metadata_errors option Faster Whisper 1.2.1 passes.
"$offline/asr/bin/pip" install --no-cache-dir "faster-whisper==$whisper_version" 'av==16.1.0' Flask
HF_HUB_DISABLE_XET=1 "$offline/asr/bin/python" - "$models/whisper-tiny" <<'PYMODEL'
import sys

from huggingface_hub import snapshot_download

snapshot_download(
    repo_id="Systran/faster-whisper-tiny",
    local_dir=sys.argv[1],
    allow_patterns=["config.json", "model.bin", "preprocessor_config.json", "tokenizer.json", "vocabulary.*"],
)
PYMODEL
rm -rf "$models/whisper-tiny/.cache"

python3 -m venv "$offline/tts"
"$offline/tts/bin/pip" install --no-cache-dir 'piper-tts[http]'
(
  cd "$models/piper"
  "$offline/tts/bin/python" -m piper.download_voices "$voice"
)
piper_version="$("$offline/tts/bin/python" -c 'from importlib.metadata import version; print(version("piper-tts"))')"

# openWakeWord's Linux ARM64 TFLite dependency supports Python 3.11.
if ! "$offline/python3.11/bin/python3.11" -c 'import ssl, venv' 2>/dev/null; then
  git clone -q --depth 1 --branch v2.6.17 https://github.com/pyenv/pyenv.git "$scratch/pyenv"
  MAKE_OPTS="-j$(nproc)" "$scratch/pyenv/plugins/python-build/bin/python-build" "$python_version" "$offline/python3.11"
fi
"$offline/python3.11/bin/python3.11" -m venv "$offline/wakeword"
"$offline/wakeword/bin/pip" install --no-cache-dir "openwakeword==$wakeword_version" 'numpy<2'
"$offline/wakeword/bin/python" - <<'PY'
from openwakeword.utils import download_models

download_models(["hey_jarvis"])
PY

# Build a fresh environment with the selected local providers. Keep the rest of
# the template available for configuring optional features on the device.
cat > "$scratch/offline.env" <<ENV
ASR_SERVER=faster-whisper
LLM_SERVER=ollama
TTS_SERVER=piper-http
IMAGE_GENERATION_SERVER=
OLLAMA_ENDPOINT=http://127.0.0.1:11434
OLLAMA_MODEL=$ollama_model
ENABLE_THINKING=false
SERVE_OLLAMA=false
FASTER_WHISPER_HOST=127.0.0.1
FASTER_WHISPER_BIND_HOST=127.0.0.1
FASTER_WHISPER_PORT=8803
FASTER_WHISPER_PYTHON_PATH=$offline/asr/bin/python
FASTER_WHISPER_MODEL_SIZE_OR_PATH=$models/whisper-tiny
FASTER_WHISPER_LANGUAGE=en
PIPER_HTTP_HOST=127.0.0.1
PIPER_HTTP_PORT=8805
PIPER_HTTP_PYTHON_PATH=$offline/tts/bin/python
PIPER_HTTP_MODEL=$models/piper/$voice.onnx
PIPER_HTTP_PATH=/synthesize
WAKE_WORD_ENABLED=true
WAKE_WORD_PYTHON_PATH=$offline/wakeword/bin/python
WAKE_WORDS=hey_jarvis
WHISPLAY_HAT_MODEL=$WHISPLAY_IMAGE_MODEL
ENV
awk -F= 'NR==FNR {replace[$1]=1; next} !($1 in replace)' "$scratch/offline.env" "$repo/.env.template" > "$scratch/image.env"
printf '\n# Offline image defaults\n' >> "$scratch/image.env"
cat "$scratch/offline.env" >> "$scratch/image.env"
install -m 0600 -o pi -g pi "$scratch/image.env" "$repo/.env"
install -d -o pi -g pi "$repo/data"

case "$WHISPLAY_IMAGE_MODEL" in
  hat)
    daemon_home=/home/pi/.whisplay-daemon
    jq '.autostart_app_id = "whisplay-ai-chatbot"' "$daemon_home/settings.json" > "$scratch/settings.json"
    install -m 0644 -o pi -g pi "$scratch/settings.json" "$daemon_home/settings.json"
    cat > "$scratch/app.json" <<JSON
{
  "app_id": "whisplay-ai-chatbot",
  "display_name": "AI Chatbot",
  "icon": "AI",
  "launch_command": "exec /usr/local/bin/whisplay-offline-launch >> $repo/chatbot.log 2>&1",
  "cwd": "$repo",
  "persist": true
}
JSON
    install -m 0644 -o pi -g pi "$scratch/app.json" "$daemon_home/app/whisplay-ai-chatbot.json"
    # The app registry is already in the image, including its launch command.
    systemctl disable whisplay-chatbot-register.service
    ;;
  hat-plus)
    desktop=/home/pi/Desktop/whisplay-ai-chatbot.desktop
    sed -i 's|^Exec=.*|Exec=/usr/local/bin/whisplay-offline-launch desktop|' "$desktop"
    install -m 0644 "$desktop" /usr/share/applications/whisplay-ai-chatbot.desktop
    install -D -m 0644 -o pi -g pi "$desktop" /home/pi/.config/autostart/whisplay-ai-chatbot.desktop
    chown pi:pi /home/pi/.config /home/pi/.config/autostart
    ;;
  *) echo "Unsupported board: $WHISPLAY_IMAGE_MODEL" >&2; exit 1 ;;
esac

# Exercise the compiled chatbot providers as pi. They read the packaged .env,
# spawn their Python children and terminate them when Node receives SIGTERM.
(
  cd "$repo"
  exec runuser -u pi -- env HOME=/home/pi HF_HUB_OFFLINE=1 node -e '
    require("./dist/cloud-api/local/faster-whisper-asr.js");
    require("./dist/cloud-api/local/piper-http-tts.js");
    process.on("SIGTERM", () => process.exit(0));
  '
) &
server_pid=$!

await_http http://127.0.0.1:8805/voices
curl --noproxy '*' -fsS --max-time 60 -H 'Content-Type: application/json' \
  -d '{"text":"Hello from Whisplay."}' http://127.0.0.1:8805/synthesize -o "$scratch/voice.wav"
test "$(head -c 4 "$scratch/voice.wav")" = RIFF
chmod 0755 "$scratch"
chmod 0644 "$scratch/voice.wav"

# The ASR host returns 400 to a POST with no audio.
for ((attempt = 1; attempt <= 120; attempt++)); do
  status="$(curl --noproxy '*' -s --max-time 2 -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8803/recognize || true)"
  [ "$status" != 400 ] || break
  kill -0 "$server_pid" 2>/dev/null || break
  sleep 1
done
recognition="$(curl --noproxy '*' -sS --max-time 60 -H 'Content-Type: application/json' \
  -d "{\"filePath\":\"$scratch/voice.wav\",\"language\":\"en\"}" http://127.0.0.1:8803/recognize)"
if ! jq -e '.recognition | strings | length > 0' <<< "$recognition"; then
  printf 'Offline transcription failed: %s\n' "$recognition" >&2
  exit 1
fi
cleanup
for url in http://127.0.0.1:8803/recognize http://127.0.0.1:8805/voices; do
  for ((attempt = 1; attempt <= 10; attempt++)); do
    curl --noproxy '*' -s --max-time 1 "$url" >/dev/null || break
    sleep 1
  done
  if [ "$attempt" -gt 10 ]; then
    echo "Chatbot child still accepting connections after shutdown: $url" >&2
    exit 1
  fi
done

as_pi "$offline/wakeword/bin/python" - <<'PY'
import numpy as np
from openwakeword.model import Model

assert Model(wakeword_models=["hey_jarvis"]).predict(np.zeros(1280, dtype=np.int16))
PY

cat > /etc/whisplay-image/offline-release <<ENV
OLLAMA_VERSION=$ollama_version
OLLAMA_MODEL=$ollama_model
FASTER_WHISPER_VERSION=$whisper_version
FASTER_WHISPER_MODEL=tiny
PIPER_HTTP_VERSION=$piper_version
PIPER_VOICE=$voice
OPENWAKEWORD_VERSION=$wakeword_version
OPENWAKEWORD_MODEL=hey_jarvis
ENV
rm -rf /home/pi/.npm/_cacache /root/.cache/huggingface
apt-get clean
