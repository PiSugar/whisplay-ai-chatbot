# Run the Whisplay HAT+ chatbot on Luckfox Lyra Zero W

This setup uses the **261020 microSD Buildroot image (Linux 6.1.99, ARMv7)**.
The chatbot serves its HAT+ web UI on port 17881. Chromium displays it on
the 480×640 touchscreen in a lightweight Xorg session.

If the card previously ran the original Whisplay SPI HAT, complete the
[driver migration steps](https://github.com/PiSugar/whisplay-plus/blob/main/luckfox/README.md#migrate-from-the-spi-whisplay-hat)
first. On a stock card, start with the
[HAT+ driver installation](https://github.com/PiSugar/whisplay-plus/blob/main/luckfox/README.md#install-the-drivers).
Continue here after rebooting into the HAT+ configuration.

For recurring network stalls, see [Wi-Fi power saving on Buildroot](luckfox.md#wi-fi-power-saving-on-the-stock-buildroot-image).

## Install the ARMv7 chatbot

Download `whisplay-ai-chatbot-luckfox.tar.gz` and its matching `.sha256`
file from the same [chatbot release](https://github.com/PiSugar/whisplay-ai-chatbot/releases).
On a computer with this repository checked out and the board connected over
USB, transfer the release files and the kiosk examples from this guide:

```sh
adb -d push whisplay-ai-chatbot-luckfox.tar.gz whisplay-ai-chatbot-luckfox.tar.gz.sha256 /opt/
adb -d push docs/luckfox-kiosk /tmp/
adb -d shell
```

Run the remaining setup commands as **root on the Buildroot host**. For a fresh
install, unpack the compiled application and its matching Debian runtime:

```sh
(
    set -eu
    cd /opt
    test ! -e whisplay-ai-chatbot
    sha256sum -c whisplay-ai-chatbot-luckfox.tar.gz.sha256
    tar xzf whisplay-ai-chatbot-luckfox.tar.gz
    cd whisplay-ai-chatbot
    sha256sum -c luckfox-debian.tgz.sha256
)
```

For an existing installation in `/opt/whisplay-ai-chatbot`, keep the application,
`.env` and provider settings. The kiosk uses `run_chatbot.sh` directly.
The SPI menu installer (`install_dependencies.sh`) requires a running
`whisplay-daemon` socket and is intended for the SPI menu workflow.

If the application already has a working `.luckfox-root` link, keep it.
Otherwise prepare the runtime from the verified bundle:

```sh
cd /opt/whisplay-ai-chatbot
(
    set -eu
    test -x .luckfox-root/usr/local/bin/node && exit 0
    sha256sum -c luckfox-debian.tgz.sha256
    digest=$(cut -d' ' -f1 luckfox-debian.tgz.sha256)
    base=/opt/whisplay-chatbot-runtimes
    mkdir -p "$base"
    if [ ! -d "$base/$digest" ]; then
        stage=$(mktemp -d "$base/.install-XXXXXX")
        trap 'rm -rf "$stage"' EXIT
        tar xzf luckfox-debian.tgz -C "$stage"
        chroot "$stage" /usr/local/bin/node -e 'process.exit(process.arch === "arm" ? 0 : 1)'
        mv "$stage" "$base/$digest"
    fi
    ln -sfn "$base/$digest" .luckfox-root
)
test -s dist/index.js && test -d node_modules
test -f .env || (umask 077 && cp .env.template .env)
```

Edit `/opt/whisplay-ai-chatbot/.env` and set the following values. Replace
existing assignments so that each setting has one active value. Configure
your chosen ASR, chat and TTS providers in the same file for voice use.

```dotenv
WHISPLAY_HAT_MODEL=hat-plus
WHISPLAY_HAT_PLUS_ENABLED=true
WHISPLAY_HAT_PLUS_PORT=17881
```

## Install Chromium and Xorg

The browser runs in a separate Debian root at `/opt/whisplay-debian`.
This keeps the graphical packages independent of the chatbot release runtime.
The kiosk launcher sets `WHISPLAY_HAT_PLUS_EXTERNAL_KIOSK=true` so the chatbot
leaves browser startup and shutdown to the kiosk session.
Reuse this root if it already contains the ARMv7 Debian installation. For a
fresh board, create it from the same verified archive. Ensure the board clock,
DNS and access to the Debian package mirrors are working before running APT.

```sh
cd /opt/whisplay-ai-chatbot
(
    set -eu
    root=/opt/whisplay-debian
    if [ ! -x "$root/usr/bin/apt-get" ]; then
        sha256sum -c luckfox-debian.tgz.sha256
        mkdir -p "$root"
        tar xzf luckfox-debian.tgz -C "$root"
    fi
    mkdir -p "$root/tmp"
    chmod 1777 "$root/tmp"
    for path in /dev /dev/pts /dev/shm /proc /sys /run/udev; do
        mkdir -p "$root$path"
        mountpoint -q "$root$path" || mount --bind "$path" "$root$path"
    done
    cp /etc/resolv.conf "$root/etc/resolv.conf"
    chroot "$root" apt-get update
    chroot "$root" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        chromium chromium-sandbox xserver-xorg-core xserver-xorg-input-libinput \
        x11-utils python3 util-linux dbus-daemon passwd fonts-noto-cjk
    install -D -m 644 /tmp/luckfox-kiosk/xorg.conf "$root/etc/X11/whisplay-plus.conf"
    install -D -m 755 /tmp/luckfox-kiosk/whisplay-kiosk-session "$root/usr/local/sbin/whisplay-kiosk-session"
    install -D -m 755 /tmp/luckfox-kiosk/whisplay-plus-kiosk /usr/local/bin/whisplay-plus-kiosk
)
```

## Start the chatbot and Chromium at boot

On the Buildroot host, install the init script and reboot:

```sh
install -D -m 755 /tmp/luckfox-kiosk/S98whisplay-time /etc/init.d/S98whisplay-time
install -D -m 755 /tmp/luckfox-kiosk/S99whisplay-plus-kiosk /etc/init.d/S99whisplay-plus-kiosk
sync
reboot
```

Buildroot starts the kiosk after the HAT+ driver on each boot. Xorg uses
`-nocursor` to hide the pointer throughout the kiosk session. GT911 touch
input stays enabled through libinput. To disable automatic startup on the next
boot, remove `/etc/init.d/S99whisplay-plus-kiosk`.

The launcher starts the chatbot if needed, waits for its HTTP endpoint, then
starts Xorg on VT7 and Chromium as the unprivileged `whisplay-kiosk` user.
Allow a few minutes for Chromium's first window on the Lyra. The touchscreen
should display **Whisplay Hat Plus**. On the tested board, the window loaded,
Chromium connected to the local chatbot, and Xorg registered GT911 as a
touchscreen. Physical-button press/release, cloud ASR, and TTS playback were
also exercised on the board. The in-app touch flow needs a separate test.

| Symptom | Check on the Buildroot host |
| --- | --- |
| UI service unavailable | Run `wget -qO - http://127.0.0.1:17881/ \| grep -i '<title>'`. Check `/tmp/whisplay-plus-chatbot.log`, the runtime link, and the HAT model in `.env`. |
| Service ready, screen blank | Check `/tmp/whisplay-kiosk.log` and `/opt/whisplay-debian/var/log/Xorg.0.log`. Confirm `cat /sys/class/drm/card0-DSI-1/modes` includes `480x640`. |
| Screen works, touch does not | Check `readlink -f /dev/input/by-path/platform-ff050000.i2c-event`. The launcher resolves the current event node and mounts `/run/udev` so libinput can identify it. Look for GT911 with type `TOUCHSCREEN` in the Xorg log. |
