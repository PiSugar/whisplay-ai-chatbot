#!/usr/bin/env bash
set -euo pipefail
app=$(cd "$(dirname "$0")/.." && pwd)
source "$app/scripts/luckfox-platform.sh"
if is_luckfox_buildroot; then
    exec bash "$app/scripts/luckfox-chroot.sh" bash scripts/install-lvgl.sh "$@"
fi
cd "$app"
privilege=()
if [[ $EUID != 0 ]]; then privilege=(sudo); fi
"${privilege[@]}" apt-get update
"${privilege[@]}" apt-get install -y --no-install-recommends build-essential cmake pkg-config patch curl ca-certificates \
    libdrm-dev libfreetype6-dev libjson-c-dev libjpeg62-turbo-dev
bash native/whisplay-plus-lvgl/build.sh
