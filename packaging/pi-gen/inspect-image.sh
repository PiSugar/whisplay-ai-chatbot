#!/usr/bin/env bash
set -euo pipefail

deploy="$(realpath "$1")"
name="$2"
IMAGE_MODEL="$3"
PROFILE="$4"
GITHUB_SHA="$5"
driver_ref="$6"
u_boot_version="$7"
metadata="$deploy/$name.os.json"
archive="$(jq -er .image_filename "$metadata")"
case "$archive" in
  "$name.img.xz") decompress=(xz -dc) ;;
  "$name.img.gz") decompress=(gzip -dc) ;;
  *) echo "Unexpected archive: $archive" >&2; exit 1 ;;
esac
(cd "$deploy" && sha256sum "$archive" > "$archive.sha256")
test "$(awk '{print $1}' "$deploy/$archive.sha256")" = "$(jq -er .image_download_sha256 "$metadata")"

scratch="$(mktemp -d)"
raw="$scratch/image.img"
root="$scratch/root"
boot="$scratch/boot"
loopdev=
cleanup() {
  sudo umount "$boot" 2>/dev/null || true
  sudo umount "$root" 2>/dev/null || true
  if [ -n "$loopdev" ]; then sudo losetup -d "$loopdev"; fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
mkdir "$root" "$boot"
raw_checksum="$("${decompress[@]}" "$deploy/$archive" | tee "$raw" | sha256sum)"
test "${raw_checksum%% *}" = "$(jq -er .extract_sha256 "$metadata")"
loopdev="$(sudo losetup --read-only --find --show --partscan "$raw")"
sudo udevadm settle
sudo mount -o ro,noload "${loopdev}p2" "$root"
sudo mount -o ro "${loopdev}p1" "$boot"

check_file() {
  local path="$1"
  if [ ! -e "${root}${path}" ]; then
    echo "Missing expected path: ${path}" >&2
    return 1
  fi
}

config="$boot/config.txt"
services="$root/etc/systemd/system"
wants="$services/multi-user.target.wants"

check_file /etc/systemd/system/chatbot.service
check_file /etc/whisplay-image/basic-release
check_file /etc/whisplay-image/u-boot-release
check_file /etc/cloud/cloud.cfg
check_file /usr/bin/nmcli
check_file /etc/polkit-1/rules.d/49-whisplay-networkmanager.rules
check_file /etc/asound.conf
sudo cmp "$deploy/../stage-whisplay/files/asound.conf" "$root/etc/asound.conf"
sudo cmp "$deploy/../stage-whisplay/files/alsa-release" "$root/etc/whisplay-image/alsa-release"
sudo grep -qxF "WHISPLAY_IMAGE_MODEL=$IMAGE_MODEL" "$root/etc/whisplay-image/basic-release"
sudo grep -qxF "WHISPLAY_IMAGE_PROFILE=$PROFILE" "$root/etc/whisplay-image/basic-release"
sudo grep -qxF "WHISPLAY_CHATBOT_REVISION=$GITHUB_SHA" "$root/etc/whisplay-image/basic-release"
sudo grep -qxF "WHISPLAY_DRIVER_VERSION=$driver_ref" "$root/etc/whisplay-image/driver-release"
sudo grep -qxF "WHISPLAY_HAT_MODEL=$IMAGE_MODEL" "$root/home/pi/whisplay-ai-chatbot/.env"
sudo grep -q 'whisplaysound' "$root/etc/asound.conf"
# All Raspberry Pi images must route playback through the driver's 48 kHz mixer.
sudo grep -qxF 'pcm.playback {' "$root/etc/asound.conf"
sudo grep -Eq '^[[:space:]]+playback\.pcm "playback"$' "$root/etc/asound.conf"
sudo grep -Eq '^[[:space:]]+slave\.pcm "dmixed"$' "$root/etc/asound.conf"
sudo sed -n '/^pcm\.dmixed {$/,/^}$/p' "$root/etc/asound.conf" |
  grep -E '^[[:space:]]+rate 48000$' >/dev/null
if [ "$PROFILE" = basic ]; then
  check_file /etc/systemd/system/whisplay-expand-rootfs.service
  check_file /usr/local/sbin/whisplay-expand-rootfs
  sudo test -L "$wants/whisplay-expand-rootfs.service"
else
  sudo test -L "$services/sysinit.target.wants/rpi-resize.service"
  sudo grep -Eq '(^|[[:space:]])resize([[:space:]]|$)' "$boot/cmdline.txt"
  sudo test -L "$wants/ollama.service"
  sudo grep -qxF 'ENABLE_THINKING=false' "$root/home/pi/whisplay-ai-chatbot/.env"
  sudo test -z "$(sudo find "$services" "$root/usr/lib/systemd/system" \
    \( -iname '*whisper*.service' -o -iname '*piper*.service' \) -print)"
fi
sudo grep -qxF "WHISPLAY_UBOOT_VERSION=$u_boot_version" "$root/etc/whisplay-image/u-boot-release"
sudo test -s "$boot/u-boot-whisplay-rpi-arm64.bin"
sudo grep -qxF 'enable_uart=1' "$config"
sudo grep -qxF 'uart_2ndstage=1' "$config"
sudo grep -qxF 'kernel=u-boot-whisplay-rpi-arm64.bin' "$config"

expect_absent() {
  local path
  for path in "$@"; do
    if sudo test -e "$path" || sudo test -L "$path"; then
      echo "Unexpected path in ${IMAGE_MODEL} image: $path" >&2
      return 1
    fi
  done
}

expect_absent "$services/whisplay-select-hat.service" "$boot/whisplay-hat.txt" "$wants/wm8960-soundcard.service"
sudo grep -Fq 'RUN{builtin}+="kmod load pisugar_battery"' "$root/etc/udev/rules.d/90-pisugar-battery.rules"
if sudo grep -Eq '^dtoverlay=(wm8960-soundcard|es8389-soundcard)([,[:space:]]|$)' "$config"; then
  echo "Found a deprecated audio overlay in $config" >&2
  exit 1
fi

if [ "$IMAGE_MODEL" = hat ]; then
  sudo test -f "$boot/logo_lcd_240_280_rgb565.bmp"
  sudo test -f "$boot/overlays/whisplay-soundcard.dtbo"
  sudo grep -qxF 'dtoverlay=whisplay-soundcard' "$config"
  for unit in whisplay-daemon whisplay-soundcard-warmup; do
    check_file "/etc/systemd/system/${unit}.service"
    sudo test -L "$wants/${unit}.service"
  done
  if [ "$PROFILE" = basic ]; then
    sudo test -L "$wants/whisplay-chatbot-register.service"
  else
    sudo grep -Fq '"autostart_app_id": "whisplay-ai-chatbot"' "$root/home/pi/.whisplay-daemon/settings.json"
    expect_absent "$wants/whisplay-chatbot-register.service"
  fi
  sudo grep -Eq '^SupplementaryGroups=([[:alnum:]_-]+[[:space:]]+)*netdev([[:space:]]|$)' "$services/whisplay-daemon.service"
  expect_absent "$boot/overlays/whisplay-plus.dtbo" "$root/etc/initramfs-tools/hooks/whisplay-plus"
  sound_module=kernel/sound/soc/codecs/snd-soc-whisplay-soundcard.ko
else
  check_file /usr/bin/chromium
  if [ "$PROFILE" = offline ]; then
    sudo grep -qxF 'Exec=/usr/local/bin/whisplay-offline-launch desktop' \
      "$root/home/pi/.config/autostart/whisplay-ai-chatbot.desktop"
  fi
  app=/usr/share/applications/whisplay-ai-chatbot.desktop
  shortcut=/home/pi/Desktop/whisplay-ai-chatbot.desktop
  check_file "$app"
  sudo test -x "$root$shortcut"
  sudo grep -qxF 'Type=Application' "$root$app"
  sudo cmp "$root$app" "$root$shortcut"
  pcmanfm_config="$(sudo sed -n '/^\[config\]$/,/^\[/p' "$root/home/pi/.config/pcmanfm/default/pcmanfm.conf")"
  grep -qxF 'single_click=1' <<< "$pcmanfm_config"
  grep -qxF 'quick_exec=0' <<< "$pcmanfm_config"
  if [ "$PROFILE" = offline ]; then
    sudo cmp "$root$app" "$root/home/pi/.config/autostart/whisplay-ai-chatbot.desktop"
  else
    sudo grep -qxF 'Exec=/home/pi/whisplay-ai-chatbot/scripts/launch-hat-plus-app.sh' "$root$app"
  fi
  panel_config="$(sudo sed -n '/^\[panel\]$/,/^\[/p' "$root/etc/xdg/wf-panel-pi/wf-panel-pi.ini")"
  grep -Eq '^widgets_left=batt([[:space:]]|$)' <<< "$panel_config"
  if grep -Eq '^widgets_right=([[:graph:]]+[[:space:]]+)*batt([[:space:]]|$)' <<< "$panel_config"; then
    echo "Found a duplicate battery widget on the right side of the desktop panel" >&2
    exit 1
  fi
  check_file /etc/modules-load.d/whisplay-hat-plus.conf
  check_file /etc/initramfs-tools/hooks/whisplay-plus
  sudo test -f "$boot/overlays/whisplay-plus.dtbo"
  sudo grep -qxF 'dtoverlay=whisplay-plus' "$config"
  test "$(sudo grep -xcF 'dtoverlay=whisplay-plus,display_dsi=1' "$config")" -eq 2
  sudo grep -qxF 'st7701p_pisugar' "$root/etc/modules-load.d/whisplay-hat-plus.conf"
  sudo grep -qxF 'snd-soc-whisplay-soundcard' "$root/etc/modules-load.d/whisplay-hat-plus.conf"
  expect_absent "$boot/overlays/whisplay-soundcard.dtbo" "$boot/logo_lcd_240_280_rgb565.bmp" "$root/home/pi/Whisplay"
  for unit in whisplay-daemon whisplay-chatbot-register whisplay-soundcard-warmup; do
    expect_absent "$services/${unit}.service" "$root/usr/lib/systemd/system/${unit}.service" "$wants/${unit}.service"
  done
  if sudo grep -Eq '^dtoverlay=whisplay-soundcard([,[:space:]]|$)' "$config"; then
    echo "Found a Whisplay HAT boot setting in the HAT+ image" >&2
    exit 1
  fi
  for option in quiet splash plymouth.ignore-serial-consoles; do
    sudo tr '[:blank:]' '\n' < "$boot/cmdline.txt" | grep -xF "$option" >/dev/null
  done
  for initramfs in initramfs8 initramfs_2712; do
    contents="$(sudo lsinitramfs "$boot/$initramfs")"
    grep -Eq '(^|/)st7701p_pisugar\.ko(\.[[:alnum:]]+)?$' <<< "$contents"
    for file in whisplay-plus.plymouth whisplay-plus.script logo.png; do
      grep -Fq "usr/share/plymouth/themes/whisplay-plus/$file" <<< "$contents"
    done
  done
  sound_module=extra/snd-soc-whisplay-soundcard.ko
fi

whisplay_kernel_releases="$(sudo find "$root/lib/modules" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -V)"
if [ -z "$whisplay_kernel_releases" ]; then
  echo "No kernel module directories found in image" >&2
  sudo find "$root/lib/modules" -mindepth 1 -maxdepth 2 -print >&2 || true
  exit 1
fi
while IFS= read -r kernel_release; do
  [ -n "$kernel_release" ] || continue
  module_dir="$root/lib/modules/$kernel_release"
  sudo test -f "$module_dir/$sound_module"
  sudo grep -Fq "$sound_module:" "$module_dir/modules.dep"
  if [ "$IMAGE_MODEL" = hat-plus ]; then
    sudo test -f "$module_dir/extra/st7701p_pisugar.ko"
    sudo grep -Fq 'extra/st7701p_pisugar.ko:' "$module_dir/modules.dep"
    expect_absent "$module_dir/kernel/sound/soc/codecs/snd-soc-whisplay-soundcard.ko"
  else
    expect_absent "$module_dir/extra/st7701p_pisugar.ko"
  fi
  battery_module="$module_dir/extra/pisugar_battery.ko"
  sudo grep -Fq 'extra/pisugar_battery.ko:' "$module_dir/modules.dep"
  vermagic="$(sudo modinfo -F vermagic "$battery_module")"
  test "${vermagic%% *}" = "$kernel_release"
done <<< "$whisplay_kernel_releases"

chatbot_exec_path_raw="$(sudo awk -F= '
  $1 == "ExecStart" {
    gsub(/\r$/, "", $2);
    sub(/^\/bin\/bash[[:space:]]+/, "", $2);
    print $2;
    exit;
  }
' "$root/etc/systemd/system/chatbot.service")"
chatbot_exec_path="$(printf '%s' "$chatbot_exec_path_raw" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//')"

if [ -z "$chatbot_exec_path" ] || ! echo "$chatbot_exec_path" | grep -q "run_chatbot.sh"; then
  echo "chatbot.service does not contain a valid run_chatbot.sh ExecStart" >&2
  echo "Raw parsed ExecStart path: ${chatbot_exec_path_raw:-<empty>}" >&2
  echo "Normalized ExecStart path: ${chatbot_exec_path:-<empty>}" >&2
  sudo cat "$root/etc/systemd/system/chatbot.service" >&2
  exit 1
fi

printf 'Resolved chatbot ExecStart path (normalized): [%q]\n' "$chatbot_exec_path"
if [ -z "$chatbot_exec_path" ] || ! sudo test -e "${root}${chatbot_exec_path}"; then
  echo "run_chatbot.sh from chatbot.service is missing: ${chatbot_exec_path:-<empty>}" >&2
  printf 'Debug missing path (escaped): [%q]\n' "${root}${chatbot_exec_path}" >&2
  echo "Debug: /home layout in image" >&2
  sudo find "$root/home" -maxdepth 4 -mindepth 1 -print || true
  echo "Debug: run_chatbot.sh candidates" >&2
  sudo find "$root" -maxdepth 6 -type f -name run_chatbot.sh -print || true
  echo "Debug: ls on expected target" >&2
  sudo ls -la "${root}${chatbot_exec_path}" >&2 || true
  sudo cat "$root/etc/systemd/system/chatbot.service" >&2 || true
  exit 1
fi

if ! sudo grep -q 'org.freedesktop.NetworkManager.' "$root/etc/polkit-1/rules.d/49-whisplay-networkmanager.rules"; then
  echo "NetworkManager polkit rule is missing expected action prefix" >&2
  sudo cat "$root/etc/polkit-1/rules.d/49-whisplay-networkmanager.rules" >&2
  exit 1
fi


# Read versions from the final filesystem after pi-gen has applied package upgrades.
software="$deploy/$name.software.env"
sudo cat "$root/etc/whisplay-image/"{basic-release,driver-release,u-boot-release} > "$software"
node_version="$(sudo chroot "$root" /usr/bin/node --version)"
package_version() {
  sudo dpkg-query --admindir="$root/var/lib/dpkg" -W -f='${Version}' "$1"
}
power_version="$(package_version pisugar-server)"
printf 'NODE_VERSION=%s\nPISUGAR_POWER_MANAGER_VERSION=%s\n' "$node_version" "$power_version" >> "$software"
if [ "$IMAGE_MODEL" = hat-plus ]; then
  chromium_version="$(package_version chromium)"
  printf 'CHROMIUM_VERSION=%s\n' "$chromium_version" >> "$software"
fi
battery_abis="$(paste -sd, <<< "$whisplay_kernel_releases")"
printf 'PISUGAR_KERNEL_MODULE=%s\n' "$battery_abis" >> "$software"
if [ "$PROFILE" = offline ]; then
  sudo cat "$root/etc/whisplay-image/offline-release" >> "$software"
fi
