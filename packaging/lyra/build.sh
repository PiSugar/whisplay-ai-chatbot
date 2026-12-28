#!/usr/bin/env bash
# Run as root on a disposable Linux builder with ARM binfmt enabled.
set -euo pipefail
tag=${1:?release tag required}
wifi_version=${2:?Sugar Wi-Fi Config release tag required}
repo=$PWD
work=$(mktemp -d)
root=$work/mount
mkdir "$root"
loop=
cleanup() {
    if mountpoint -q "$root"; then umount -R "$root"; fi
    if [[ -n "$loop" ]]; then losetup -d "$loop"; fi
}
trap cleanup EXIT
truncate -s 6G lyra-whisplay-plus.img
sgdisk -e lyra-whisplay-plus.img
parted -s lyra-whisplay-plus.img resizepart 3 100%
loop=$(losetup --find --show --partscan lyra-whisplay-plus.img)
part=${loop}p3
udevadm settle
[[ $(lsblk -ndo START "$part") == 65536 ]]
resize2fs "$part"
mount "$part" "$root"
# Install the HAT+ files that match the boot FIT and kernel from the SDK job.
for pair in \
    "luckfox/asound.conf:etc/asound.conf" "luckfox/S35whisplay-plus:etc/init.d/S35whisplay-plus" \
    "luckfox/whisplay-hardware:usr/bin/whisplay-hardware" \
    "sensors/whisplay_sensors.py:usr/share/whisplay-plus/whisplay_sensors.py"; do
    install -D --preserve-timestamps -m "$(stat -c %a "driver/${pair%%:*}")" "driver/${pair%%:*}" "$root/${pair#*:}"
    cmp "driver/${pair%%:*}" "$root/${pair#*:}"
done
kernel_release=$(cat inputs/kernel-release.txt)
test -d "$root/lib/modules/$kernel_release"
install -Dm644 inputs/snd-soc-whisplay-plus.ko "$root/lib/modules/$kernel_release/extra/snd-soc-whisplay-plus.ko"
test "$(modinfo -F vermagic inputs/snd-soc-whisplay-plus.ko | cut -d' ' -f1)" = "$kernel_release"
boot=${loop}p2
test "$(lsblk -ndo PARTLABEL "$boot")" = boot
python3 -B prepare-boot.py "$boot" inputs/hat-plus-boot.img driver "$work/base.fit"
python3 chromium/fit.py "$work/base.fit" checkpoint-runtime/zImage "$work/boot.img" 12582912
kernel_release=6.1.99-lyracr1
cp -a checkpoint-runtime/lib/modules/"$kernel_release" "$root/lib/modules/"
for module in "$root/lib/modules/$kernel_release"/{wifi,extra}/*.ko; do
    test "$(modinfo -F vermagic "$module" | cut -d' ' -f1)" = "$kernel_release"
done
test "$(stat -c %s "$work/boot.img")" -le "$(blockdev --getsize64 "$boot")"
dd if="$work/boot.img" of="$boot" conv=fsync status=none
cmp -n "$(stat -c %s "$work/boot.img")" "$work/boot.img" "$boot"
if compgen -G "$root/etc/ssh/ssh_host_*_key" >/dev/null; then exit 1; fi

app=$root/opt/whisplay-ai-chatbot
gui=$root/opt/whisplay-debian
mkdir -p "$root/opt" "$gui"
tar -xzf inputs/whisplay-ai-chatbot-luckfox.tar.gz -C "$root/opt"
test -x "$app/bin/whisplay"
# LVGL and the checkpoint scripts are built from this tag, including the touch fix.
for source in native/whisplay-plus-lvgl/main.c python/hat-plus-lvgl.py docs/luckfox-kiosk/{whisplay-chromium-checkpoint,whisplay-kiosk-session,S99whisplay-plus-kiosk}; do
    cmp "../../$source" "$app/$source"
done
ln -s /opt/whisplay-ai-chatbot/bin/whisplay "$root/usr/bin/whisplay"
(cd "$app" && sha256sum -c luckfox-debian.tgz.sha256)
digest=$(cut -d' ' -f1 "$app/luckfox-debian.tgz.sha256")
runtime=/opt/whisplay-chatbot-runtimes/$digest
mkdir -p "$root$runtime"
tar -xzf "$app/luckfox-debian.tgz" -C "$root$runtime"
ln -s "$runtime" "$app/.luckfox-root"
tar -xzf "$app/luckfox-debian.tgz" -C "$gui"
mkdir -p "$gui"/{proc,sys,dev,tmp} "$root$runtime/tmp"
chmod 1777 "$gui/tmp" "$root$runtime/tmp"
mount --rbind /dev "$gui/dev"
mount --make-rslave "$gui/dev"
mount -t proc proc "$gui/proc"
mount -t sysfs -o ro sysfs "$gui/sys"
cp -L /etc/resolv.conf "$gui/etc/resolv.conf"
# The chroot is offline during provisioning and its services start on the board.
chroot "$gui" /usr/local/bin/node -p 'process.arch'
printf '#!/bin/sh\nexit 101\n' > "$gui/usr/sbin/policy-rc.d"
chmod 755 "$gui/usr/sbin/policy-rc.d"
chroot "$gui" apt-get -o Acquire::Retries=3 update
chroot "$gui" env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
    chromium chromium-sandbox xserver-xorg-core xserver-xorg-input-libinput x11-utils \
    python3 util-linux dbus-daemon passwd fonts-noto-cjk tigervnc-standalone-server tigervnc-viewer \
    xdotool xauth libnet1 libnftables1 libprotobuf-c1 libnl-3-200 libbsd0
install -Dm755 checkpoint-runtime/criu "$gui/usr/sbin/criu"
chroot "$gui" /usr/sbin/criu --version
install -Dm755 "$app/packaging/lyra/chromium/whisplay-clock.so" "$gui/usr/local/lib/whisplay-clock.so"
chroot "$gui" /usr/bin/ldd /usr/local/lib/whisplay-clock.so > "$work/clock-libraries"
if grep -q 'not found' "$work/clock-libraries"; then exit 1; fi
chroot "$gui" useradd --create-home --shell /bin/sh whisplay-kiosk
chroot "$gui" apt-get clean
rm "$gui/usr/sbin/policy-rc.d"
rm -rf "$gui/var/lib/apt/lists"
# Follow the host resolver. The kiosk root does not share the host's /tmp.
ln -sfn /run/whisplay-resolv.conf "$gui/etc/resolv.conf"
kiosk=$app/docs/luckfox-kiosk
install -Dm644 "$kiosk/xorg.conf" "$gui/etc/X11/whisplay-plus.conf"
install -Dm755 "$kiosk/whisplay-chromium-checkpoint" "$gui/usr/local/sbin/whisplay-chromium-checkpoint"
install -Dm755 "$kiosk/whisplay-kiosk-session" "$gui/usr/local/sbin/whisplay-kiosk-session"
install -Dm755 "$kiosk/whisplay-plus-kiosk" "$root/usr/local/bin/whisplay-plus-kiosk"
for service in S98whisplay-time S99whisplay-plus-kiosk; do
    install -Dm755 "$kiosk/$service" "$root/etc/init.d/$service"
done
install -Dm644 80-whisplay-camera.rules "$root/etc/udev/rules.d/80-whisplay-camera.rules"
install -m600 "$app/.env.template" "$app/.env"
python3 - "$app/.env" "$root" <<'PY'
from pathlib import Path
import re
import sys
env, root = map(Path, sys.argv[1:])
settings = dict(ENABLE_CAMERA="true", USB_CAMERA_DEVICE="/dev/whisplay-usb-camera",
                ENABLE_THINKING="false", WHISPLAY_HAT_MODEL="hat-plus",
                WHISPLAY_HAT_PLUS_ENABLED="true", WHISPLAY_HAT_PLUS_UI="lvgl",
                WHISPLAY_HAT_PLUS_CHROMIUM_PREWARM="true", WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT="true", WHISPLAY_HAT_PLUS_PORT="17881")
text = env.read_text()
for key, value in settings.items():
    if key == "WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT":
        text = text.replace("Experimental LVGL checkpoint (default false)", "Experimental LVGL checkpoint (enabled on this Whisplay Lyra image)")
        assert text.count(key + "=false") == 1
        text = text.replace(key + "=false", key + "=true")
        continue
    text = re.sub(rf"(?m)^{key}=.*\n?", "", text)
env.write_text(text.rstrip() + "\n\n" + "".join(f"{k}={v}\n" for k, v in settings.items() if k != "WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT"))
wifi = root / "usr/bin/wifibt-init.sh"
text = wifi.read_text().replace("IF_FILE=", "WIFIBT_MODULE_DIR=/lib/modules/6.1.99-lyracr1/wifi\nIF_FILE=", 1)
old = 'insmod "$1.ko" fw_no_sleep=1'
assert text.count(old) == 1
# USB hotplug can load the driver before wifibt-init reaches insmod.
options = "ps_on=0 reorder_timeout=20"
conf = root / "etc/modprobe.d/whisplay-aic8800.conf"
conf.parent.mkdir(parents=True, exist_ok=True)
conf.write_text(f"options aic8800_fdrv {options}\n")
wifi.write_text(text.replace(old, old + f'\n\t\telif [ "$1" = "aic8800_fdrv" ]; then\n\t\t\tinsmod "$1.ko" {options}'))
# Follow DHCP changes without blocking the local UI on a network lease.
launcher = root / "usr/local/bin/whisplay-plus-kiosk"
text = launcher.read_text()
old = 'for path in /dev /dev/pts /dev/shm /sys /proc /run/udev; do'
assert text.count(old) == 1
launcher.write_text(text.replace(old, '''mkdir -p "$root/run/whisplay-host-tmp"
    mountpoint -q "$root/run/whisplay-host-tmp" || mount -o bind,ro /tmp "$root/run/whisplay-host-tmp"
    ''' + old))
PY
ln -sfn whisplay-host-tmp/resolv.conf "$gui/run/whisplay-resolv.conf"

tar -xzf inputs/sugar.tgz -C "$work"
sugar=$work/arm-unknown-linux-musleabihf
install -Dm755 "$sugar/pisugar-server" "$root/usr/bin/pisugar-server"
install -Dm755 "$sugar/pisugar-programmer" "$root/usr/local/bin/pisugar-programmer"
install -Dm644 "$sugar/pisugar-server-conf/config.json" "$root/etc/pisugar-server/config.json"
install -Dm755 S98pisugar "$root/etc/init.d/S98pisugar"
wifi_dir=/opt/sugar-wifi-config
install -Dm755 inputs/sugar-wifi-conf-lyra-zero-w "$root$wifi_dir/sugar-wifi-conf"
install -Dm644 sugar-wifi-config.json "$root$wifi_dir/custom_config.json"
ln -sfn "$wifi_dir/sugar-wifi-conf" "$root/usr/local/bin/sugar-wifi-conf"
install -Dm755 S02sugar-lyra-bluetooth "$root/etc/init.d/S02sugar-lyra-bluetooth"
install -Dm755 S34lyra-antenna "$root/etc/init.d/S34lyra-antenna"
test -x "$root/etc/init.d/S34lyra-antenna"
chroot "$root" /bin/sh -n /etc/init.d/S34lyra-antenna
install -Dm755 S99sugar-wifi-config "$root/etc/init.d/S99sugar-wifi-config"
install -Dm755 S99whisplay-wifi "$root/etc/init.d/S99whisplay-wifi"
chroot "$root" /bin/sh -n /etc/init.d/S99whisplay-wifi
chroot "$root" /bin/sh -c 'command -v arping && command -v wpa_cli && command -v ip'
# The 512 MiB board needs room to evict cold anonymous pages while Chromium
# loads an app. Buildroot's inittab runs swapon -a before the kiosk starts.
swapfile=/opt/whisplay-swap/swapfile
install -d -m 700 "$root/opt/whisplay-swap"
(umask 077; fallocate -l 192M "$root$swapfile")
mkswap "$root$swapfile"
printf '\n%s none swap defaults 0 0\n' "$swapfile" >> "$root/etc/fstab"
test -s "$root/lib/modules/$kernel_release/wifi/aic_btusb.ko"
chroot "$root" /usr/local/bin/sugar-wifi-conf --help >/dev/null
test -s "$root/lib/modules/$kernel_release/extra/snd-soc-whisplay-plus.ko"
test -x "$root/etc/init.d/S35whisplay-plus"
test -s "$root/usr/share/whisplay-plus/whisplay_sensors.py"
test -x "$app/native/whisplay-plus-lvgl/build/whisplay-plus-lvgl"
# Verify the actual ARM loader and all linked libraries in the release runtime.
cp "$app/native/whisplay-plus-lvgl/build/whisplay-plus-lvgl" "$root$runtime/tmp/check-lvgl"
chroot "$root$runtime" /usr/bin/ldd /tmp/check-lvgl > "$work/libraries"
cat "$work/libraries"
if grep -q 'not found' "$work/libraries"; then exit 1; fi
rm "$root$runtime/tmp/check-lvgl"
chroot "$root" /usr/bin/pisugar-server --version
{
    echo "Board: Luckfox Lyra Zero W microSD / SDK 202610 / Linux $kernel_release ARMv7"
    echo "HAT+ driver: $(git -c safe.directory="$repo/driver" -C driver rev-parse HEAD)"
    echo "Chatbot: $tag, LVGL with Chromium checkpoint enabled and normal prewarm fallback, thinking disabled"
    echo 'Wi-Fi antenna: onboard (GPIO55 high)'
    echo "Sugar Wi-Fi Config: $wifi_version (Lyra Zero W)"
    echo 'PiSugar Power Manager: v2.4.1, PiSugar 3 I2C bus 1'
    chroot "$gui" chromium --version
    chroot "$root$runtime" /usr/local/bin/node --version
    chroot "$gui" dpkg-query -W chromium-sandbox xserver-xorg-core xserver-xorg-input-libinput fonts-noto-cjk
    cat inputs.sha256 inputs/whisplay-ai-chatbot-luckfox.tar.gz.sha256
} | tee lyra-whisplay-plus.info
sync
umount -R "$root"
