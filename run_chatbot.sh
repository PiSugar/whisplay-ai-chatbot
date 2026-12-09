#!/bin/bash
project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$project_root/scripts/luckfox-platform.sh"
if is_luckfox_buildroot; then
    exec bash "$project_root/scripts/luckfox-chroot.sh" bash run_chatbot.sh "$@"
fi

# Set working directory and environment
os_name=$(uname -s 2>/dev/null || echo "unknown")
is_linux=false
is_darwin=false
is_windows=false
case "$os_name" in
  Linux*) is_linux=true ;;
  Darwin*) is_darwin=true ;;
  MINGW*|MSYS*|CYGWIN*) is_windows=true ;;
esac

if [ "$is_linux" = true ] &&
   [ "${WHISPLAY_ALLOW_LEGACY_CHATBOT_SERVICE:-false}" != "true" ] &&
   grep -q 'chatbot\.service' /proc/self/cgroup 2>/dev/null &&
   { systemctl is-active --quiet whisplay-daemon.service 2>/dev/null || [ -S /tmp/whisplay-daemon.sock ]; }; then
  echo "whisplay-daemon is active; legacy chatbot.service mode is disabled to avoid duplicate ASR/TTS ports."
  echo "Use the Whisplay daemon launcher, or run: whisplay service restart"
  while true; do
    sleep 3600
  done
fi

# Older service units can still have the previous NVM version on PATH.
source "$(dirname "${BASH_SOURCE[0]}")/scripts/with-node.sh"
whisplay_require_node || exit 1

# Find the unified Whisplay sound card first; keep legacy names as fallback.
card_index=""
card_name=""
audio_supported=false
if [ "$is_linux" = true ] && [ -r "/proc/asound/cards" ] && command -v amixer >/dev/null 2>&1; then
  card_info=$(awk '/whisplaysound|wm8960soundcard|es8389soundcard/ {print $1 " " $2; exit}' /proc/asound/cards)
  if [ -n "$card_info" ]; then
    card_index=$(echo "$card_info" | awk '{print $1}')
    card_name=$(echo "$card_info" | awk '{print $2}' | tr -d '[]:')
    audio_supported=true
    echo "Using sound card: ${card_name:-unknown} (index ${card_index})"
  else
    echo "Whisplay sound card not found; using default audio devices."
  fi
else
  echo "Audio setup skipped for OS: $os_name"
fi

# Output current environment information (for debugging)
echo "===== Start time: $(date) =====" 
echo "Current user: $(whoami)" 
echo "Working directory: $(pwd)" 
working_dir=$(pwd)
echo "PATH: $PATH" 
if command -v python3 >/dev/null 2>&1; then
  echo "Python version: $(python3 --version)"
else
  echo "Python version: not found"
fi
if command -v node >/dev/null 2>&1; then
  echo "Node version: $(node --version)"
else
  echo "Node version: not found"
fi

# Start the service
echo "Starting Node.js application..."
cd $working_dir

get_env_value() {
  if grep -Eq "^[[:space:]]*$1[[:space:]]*=" .env; then
    val=$(grep -E "^[[:space:]]*$1[[:space:]]*=" .env | tail -n1 | cut -d'=' -f2-)
    # trim whitespace and surrounding quotes
    echo "$(echo "$val" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  else
    echo ""
  fi
}

# load .env variables, exclude comments and empty lines
# check if .env file exists
initial_volume_percent=""
default_initial_volume_percent=80
serve_ollama=false
if [ -f ".env" ]; then
  # Load only SERVE_OLLAMA from .env (ignore comments/other vars)
  SERVE_OLLAMA=$(get_env_value "SERVE_OLLAMA")
  [ -n "$SERVE_OLLAMA" ] && export SERVE_OLLAMA
  
  CUSTOM_FONT_PATH=$(get_env_value "CUSTOM_FONT_PATH")
  [ -n "$CUSTOM_FONT_PATH" ] && export CUSTOM_FONT_PATH

  INITIAL_VOLUME_PERCENT=$(get_env_value "INITIAL_VOLUME_PERCENT")

  INITIAL_VOLUME_LEVEL=$(get_env_value "INITIAL_VOLUME_LEVEL")
  if [ -n "$INITIAL_VOLUME_LEVEL" ]; then
    echo "[Volume] INITIAL_VOLUME_LEVEL is deprecated and ignored. Please use INITIAL_VOLUME_PERCENT (0-100) instead."
  fi

  WHISPER_MODEL_SIZE=$(get_env_value "WHISPER_MODEL_SIZE")
  [ -n "$WHISPER_MODEL_SIZE" ] && export WHISPER_MODEL_SIZE

  FASTER_WHISPER_MODEL_SIZE=$(get_env_value "FASTER_WHISPER_MODEL_SIZE")
  [ -n "$FASTER_WHISPER_MODEL_SIZE" ] && export FASTER_WHISPER_MODEL_SIZE

  ALSA_INPUT_DEVICE=$(get_env_value "ALSA_INPUT_DEVICE")
  [ -n "$ALSA_INPUT_DEVICE" ] && export ALSA_INPUT_DEVICE

  ALSA_OUTPUT_DEVICE=$(get_env_value "ALSA_OUTPUT_DEVICE")
  [ -n "$ALSA_OUTPUT_DEVICE" ] && export ALSA_OUTPUT_DEVICE

  WHISPLAY_HAT_MODEL=$(get_env_value "WHISPLAY_HAT_MODEL")
  [ -n "$WHISPLAY_HAT_MODEL" ] && export WHISPLAY_HAT_MODEL

  echo ".env variables loaded."

  # check if SERVE_OLLAMA is set to true
  if [ "$SERVE_OLLAMA" = "true" ]; then
    serve_ollama=true
  fi

  if [ -n "$INITIAL_VOLUME_PERCENT" ] && [ "$INITIAL_VOLUME_PERCENT" != "auto" ]; then
    initial_volume_percent=$INITIAL_VOLUME_PERCENT
  fi
else
  echo ".env file not found, please create one based on .env.template."
  exit 1
fi

# Detect Hat Plus before any startup volume write. Both HAT models use the same
# sound-card name, so use the explicit model setting or the connected DSI panel.
is_hat_plus=false
case "${WHISPLAY_HAT_MODEL:-auto}" in
  hat-plus) is_hat_plus=true ;;
  hat) is_hat_plus=false ;;
  *)
    for dsi_status in /sys/class/drm/*DSI*/status /sys/class/drm/*dsi*/status; do
      if [ -r "$dsi_status" ] && grep -qi '^connected$' "$dsi_status"; then
        is_hat_plus=true
        break
      fi
    done
    ;;
esac

# Startup volume initialization is for Whisplay HAT only. Hat Plus retains its
# current hardware volume because it is controlled from the on-screen UI.
if [ "$is_hat_plus" = true ]; then
  echo "[Volume] Hat Plus detected; keeping the current speaker volume."
elif [ "$audio_supported" = true ]; then
  if [ -z "$initial_volume_percent" ]; then
    initial_volume_percent=$default_initial_volume_percent
  fi

  if [ "$card_name" = "whisplaysound" ]; then
    amixer -c "$card_name" cset name='speaker' "$initial_volume_percent" >/dev/null 2>&1 || true
  else
    amixer -c "$card_index" set Speaker "${initial_volume_percent}%" >/dev/null 2>&1 || true
  fi
fi

if [ -n "$card_name" ]; then
  export SOUND_CARD_NAME="$card_name"
  export SOUND_CARD_INDEX="$card_index"
  export ALSA_INPUT_DEVICE="${ALSA_INPUT_DEVICE:-hw:${card_name},0}"
  if [ -z "$ALSA_OUTPUT_DEVICE" ]; then
    if [ "$card_name" = "whisplaysound" ] && command -v aplay >/dev/null 2>&1 && aplay -L 2>/dev/null | grep -Fxq playback; then
      export ALSA_OUTPUT_DEVICE="playback"
    else
      export ALSA_OUTPUT_DEVICE="plughw:${card_name},0"
    fi
  fi
  echo "ALSA input device: $ALSA_INPUT_DEVICE"
  echo "ALSA output device: $ALSA_OUTPUT_DEVICE"
fi

if [ "$serve_ollama" = true ]; then
  echo "Starting Ollama server..."
  export OLLAMA_KEEP_ALIVE=-1 # ensure Ollama server stays alive
  OLLAMA_HOST=0.0.0.0:11434 ollama serve &
fi

# Auto-launch the Hat Plus UI using the model detected above.
if [ "$is_hat_plus" = true ] && [ "${WHISPLAY_HAT_PLUS_UI:-web}" = web ] &&
   [ "${WHISPLAY_HAT_PLUS_EXTERNAL_KIOSK:-false}" != true ] &&
   [ -f "scripts/start-hat-plus-ui.sh" ]; then
  echo "Hat Plus detected, launching Hat Plus UI in background..."
  bash scripts/start-hat-plus-ui.sh &
  hat_plus_ui_pid=$!
fi

# if file use_npm exists and is true, use npm
if [ -f "use_npm" ]; then
  use_npm=true
else
  use_npm=false
fi

if [ -f "dist/index.js" ] && command -v node >/dev/null 2>&1; then
  echo "Starting compiled application directly..."
  if [ -n "$card_index" ]; then
    SOUND_CARD_INDEX=$card_index node dist/index.js
  else
    node dist/index.js
  fi
elif [ "$use_npm" = true ]; then
  echo "Using npm to start the application..."
  if [ -n "$card_index" ]; then
    SOUND_CARD_INDEX=$card_index npm start
  else
    npm start
  fi
else
  echo "Using yarn to start the application..."
  if [ -n "$card_index" ]; then
    SOUND_CARD_INDEX=$card_index yarn start
  else
    yarn start
  fi
fi

# After the service ends, perform cleanup
echo "Cleaning up after service..."

# Stop Hat Plus UI browser if we launched it
if [ -n "$hat_plus_ui_pid" ]; then
  echo "Stopping Hat Plus UI browser..."
  kill $hat_plus_ui_pid 2>/dev/null
  pkill -f "firefox.*17881" 2>/dev/null || true
  pkill -f "chromium.*17881" 2>/dev/null || true
fi

if [ "$serve_ollama" = true ]; then
  echo "Stopping Ollama server..."
  if command -v pkill >/dev/null 2>&1; then
    pkill ollama
  else
    echo "pkill not available; please stop ollama manually if needed."
  fi
fi

# Record end status
echo "===== Service ended: $(date) ====="
