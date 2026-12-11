#!/bin/bash
# Start browser in kiosk mode for the Whisplay Hat Plus DSI display (480x640)
# This script waits for the Hat Plus web server to become available,
# then launches a browser in fullscreen kiosk mode on the local display.

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
project_dir=$(dirname "$script_dir")

read_setting() {
  [ -r "$project_dir/.env" ] || return 0
  sed -nE "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*([^#]*).*/\1/p" "$project_dir/.env" |
    tail -n 1 | tr -d '[:space:]\042\047'
}

ui_mode=${WHISPLAY_HAT_PLUS_UI:-$(read_setting WHISPLAY_HAT_PLUS_UI)}
if [ "${ui_mode,,}" = lvgl ] || [ "${WHISPLAY_HAT_PLUS_EXTERNAL_KIOSK:-false}" = true ]; then
  exit 0
fi

HAT_PLUS_PORT="${WHISPLAY_HAT_PLUS_PORT:-$(read_setting WHISPLAY_HAT_PLUS_PORT)}"
HAT_PLUS_URL="http://localhost:${HAT_PLUS_PORT:-17881}/"
MAX_WAIT=60

# Hold one lock for the lifetime of the kiosk, including while HTTP is starting.
kiosk_dir="${XDG_CONFIG_HOME:-$HOME/.config}/whisplay"
mkdir -p -m 0700 "$kiosk_dir" || exit 1
exec 9>"$kiosk_dir/hat-plus-kiosk.lock"
flock -n 9 || exit 0

# Detect display server: Wayland (labwc) or X11
if [ -S "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/wayland-0" ]; then
  DISPLAY_SERVER="wayland"
  export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  export MOZ_ENABLE_WAYLAND=1
else
  DISPLAY_SERVER="x11"
  export DISPLAY="${DISPLAY:-:0}"
fi
echo "[hat-plus-ui] Display server: ${DISPLAY_SERVER}"

echo "[hat-plus-ui] Waiting for web server at ${HAT_PLUS_URL} ..."

waited=0
while ! curl -s -o /dev/null -w "%{http_code}" "$HAT_PLUS_URL" 2>/dev/null | grep -q "200"; do
  sleep 1
  waited=$((waited + 1))
  if [ "$waited" -ge "$MAX_WAIT" ]; then
    echo "[hat-plus-ui] Timeout waiting for web server after ${MAX_WAIT}s"
    exit 1
  fi
done

echo "[hat-plus-ui] Server is ready, launching browser kiosk ..."

# Prefer Chromium for the HAT+ kiosk.
BROWSER_BIN=""
if command -v chromium &>/dev/null; then
  BROWSER_BIN="chromium"
elif command -v chromium-browser &>/dev/null; then
  BROWSER_BIN="chromium-browser"
elif command -v firefox &>/dev/null; then
  BROWSER_BIN="firefox"
else
  echo "[hat-plus-ui] Error: no browser found. Install firefox or chromium"
  exit 1
fi

echo "[hat-plus-ui] Using browser: ${BROWSER_BIN}"

if [ "$BROWSER_BIN" = "firefox" ]; then
  exec firefox --kiosk "$HAT_PLUS_URL"
else
  # Keep the local kiosk separate from normal browser sessions.
  kiosk_profile="$kiosk_dir/chromium-kiosk"
  mkdir -p -m 0700 "$kiosk_profile" || exit 1

  CHROMIUM_ARGS=(
    "--user-data-dir=$kiosk_profile"
    --kiosk
    --noerrdialogs
    --disable-infobars
    --no-first-run
    --start-fullscreen
    --disable-translate
    --disable-features=TranslateUI
    --disable-session-crashed-bubble
    --disable-component-update
    --disable-restore-session-state
    --autoplay-policy=no-user-gesture-required
    --check-for-update-interval=31536000
  )

  if [ "$DISPLAY_SERVER" = "wayland" ]; then
    CHROMIUM_ARGS+=(--ozone-platform=wayland)
  fi

  exec bash "$script_dir/with-node.sh" node "$script_dir/launch-hat-plus-chromium.js" \
    "$BROWSER_BIN" "$HAT_PLUS_URL" "${CHROMIUM_ARGS[@]}"
fi
