#!/usr/bin/env bash
set -euo pipefail

latest_release() {
  local repository="$1" url tag
  url="$(curl -fsSL --retry 3 --max-time 40 -o /dev/null -w '%{url_effective}' \
    "https://github.com/PiSugar/$repository/releases/latest")"
  tag="${url##*/}"
  if [[ "$url" != "https://github.com/PiSugar/$repository/releases/tag/"* ]] ||
     ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "Could not resolve the stable release for $repository. GitHub returned $url" >&2
    return 1
  fi
  printf '%s\n' "$tag"
}

# Resolve main once so Basic and Offline use the same ALSA profile.
latest_main() {
  local revision
  revision="$(git ls-remote --exit-code "https://github.com/PiSugar/$1.git" refs/heads/main | cut -f1)"
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]] || return 1
  printf '%s\n' "$revision"
}

hat_alsa="$(latest_main Whisplay)"
plus_alsa="$(latest_main whisplay-plus)"
hat_driver="$(latest_release Whisplay)"
plus_driver="$(latest_release whisplay-plus)"
power_manager="$(latest_release pisugar-power-manager-rs)"
wifi_config="$(latest_release sugar-wifi-conf)"
u_boot="$(latest_release whisplay-u-boot)"
printf '%s\n' \
  "WHISPLAY_HAT_ALSA_REVISION=$hat_alsa" \
  "WHISPLAY_PLUS_ALSA_REVISION=$plus_alsa" \
  "WHISPLAY_HAT_DRIVER_VERSION=$hat_driver" \
  "WHISPLAY_PLUS_DRIVER_VERSION=$plus_driver" \
  "WHISPLAY_POWER_MANAGER_VERSION=$power_manager" \
  "WHISPLAY_WIFI_VERSION=$wifi_config" \
  "WHISPLAY_UBOOT_VERSION=$u_boot"
