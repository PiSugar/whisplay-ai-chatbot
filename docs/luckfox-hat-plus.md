# Run the Whisplay HAT+ chatbot on Luckfox Lyra Zero W

For a ready-to-flash card, follow the
[Lyra Whisplay Plus Wiki](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Prebuilt-Image-Lyra-Whisplay-Plus).
The image includes the drivers and kiosk, so skip the manual installation
below. Read [Chromium quick restore](#optional-chromium-checkpoint-on-lyra)
before running HTML apps.

## USB webcam

Connect a UVC webcam to the Lyra USB **host** port. Lyra images built with
USB camera support expose the camera as `/dev/whisplay-usb-camera`. The camera
button appears in Chat when the webcam is connected. Open the preview and
use the on-screen shutter or the HAT+ button to take a photo.

For an existing installation, check that the host enumerates the camera with
`lsusb` and that its kernel provides `uvcvideo`. Install
`packaging/lyra/80-whisplay-camera.rules` in `/etc/udev/rules.d/`, run
`udevadm control --reload-rules` and reconnect the camera. Set the following
in the chatbot's `.env` and restart the kiosk:

```ini
ENABLE_CAMERA=true
USB_CAMERA_DEVICE=/dev/whisplay-usb-camera
```

The clockwise arrow in the upper-right corner of the Web and LVGL previews
rotates the USB camera by 90° per tap. The preview and photos use the new
angle immediately, and the chatbot saves it in `USB_CAMERA_ROTATION`.

The default capture size is 640×480. Set `USB_CAMERA_SIZE` to a supported
resolution if the camera requires another size.

## Manual setup

This setup uses the **261020 microSD Buildroot image (Linux 6.1.99, ARMv7)**.
This guide uses the native **LVGL** interface on the 480×640 touchscreen.
It runs directly through DRM/KMS with GT911 touch input. Xorg and Chromium
are needed for HTML apps and the optional Web interface. The application-wide default
remains `web`; this Luckfox setup explicitly selects `lvgl`.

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
WHISPLAY_HAT_PLUS_UI=lvgl
WHISPLAY_HAT_PLUS_PORT=17881
```

## Prepare the LVGL frontend

ARMv7 bundles built from this version include the native executable and its runtime libraries.
Check for the binary after unpacking the application:

```sh
cd /opt/whisplay-ai-chatbot
test -x native/whisplay-plus-lvgl/build/whisplay-plus-lvgl
```

If it is missing, use a checkout containing `native/whisplay-plus-lvgl` and
build it on the board with the supplied installer:

```sh
cd /opt/whisplay-ai-chatbot
bash scripts/install-lvgl.sh
```

The installer enters the application's Debian runtime, installs the build
and native-library dependencies, and compiles LVGL. Building requires working
network access and a correct clock. It does not require the separate
`/opt/whisplay-debian` graphical runtime.

## Start LVGL at boot

On the Buildroot host, install the launcher and init scripts, then reboot:

```sh
install -D -m 755 /tmp/luckfox-kiosk/whisplay-plus-kiosk /usr/local/bin/whisplay-plus-kiosk
install -D -m 755 /tmp/luckfox-kiosk/S98whisplay-time /etc/init.d/S98whisplay-time
install -D -m 755 /tmp/luckfox-kiosk/S99whisplay-plus-kiosk /etc/init.d/S99whisplay-plus-kiosk
sync
reboot
```

The launcher reads `WHISPLAY_HAT_PLUS_UI` from `.env` and starts the chatbot
and native frontend directly in LVGL mode. It sets
`WHISPLAY_HAT_PLUS_EXTERNAL_KIOSK=true` to own frontend startup.
The Settings panel displays Interface as read-only. To switch modes, edit
`WHISPLAY_HAT_PLUS_UI` in `.env` and restart the service.
Keep any previous Xorg/Chromium kiosk stopped so LVGL can acquire the DRM
display. The LVGL controller detects the Goodix touch event device at startup;
the physical HAT+ button is handled separately by the chatbot.

The Debian runtime follows the host's DHCP-managed `/tmp/resolv.conf` through
a symlink, even before Wi-Fi creates that file. The interface can therefore
start before DNS is ready. Cloud ASR, chat and TTS still need networking and
the [time synchronization service](luckfox.md#clock-synchronization-after-boot).

After boot, check the frontend log:

```sh
tail -n 40 /tmp/whisplay-kiosk.log
```

Look for `Whisplay Plus LVGL ready 480x640`. Test the Chat/App tabs and the
physical recording button on the touchscreen device. To restart after changing
`.env` or installing updated frontend code:

```sh
/etc/init.d/S99whisplay-plus-kiosk stop
/etc/init.d/S99whisplay-plus-kiosk start
```

To disable automatic startup, stop the service and remove
`/etc/init.d/S99whisplay-plus-kiosk`.

## Troubleshooting LVGL

| Symptom | Check on the Buildroot host |
| --- | --- |
| No UI after boot | Check `/tmp/whisplay-kiosk.log`, `.env` (`WHISPLAY_HAT_PLUS_UI=lvgl`), the `.luckfox-root` link and the native executable. |
| Missing native library | Run `bash scripts/luckfox-chroot.sh ldd native/whisplay-plus-lvgl/build/whisplay-plus-lvgl` from the project directory. Install the matching runtime bundle or run `bash scripts/install-lvgl.sh`. |
| Display unavailable or blank | Check `/dev/dri/card0` and `cat /sys/class/drm/card0-DSI-1/modes` for `480x640`. Stop other Xorg/Chromium sessions holding the display. |
| Landscape cropped or blank below | Use the current native build with its DRM rotation patch. A logical LVGL screenshot does not establish what reached the panel; inspect the actual display. |
| Touch does not respond | Check `/sys/class/input/event*/device/name` for Goodix and the log for input errors. If necessary set `WHISPLAY_LVGL_TOUCH=/dev/input/eventN` to the actual device in `.env`, then restart. |
| Cloud recognition fails after boot | Check Wi-Fi, DNS, `date -u` and `/tmp/whisplay-time.log`. |

In LVGL mode the HTTP root does not serve the Web interface. An HTTP 404 at
`http://127.0.0.1:17881/` is not a frontend startup failure.

## Run generated HTML apps

The Lyra image reserves 192 MiB on the microSD card for swap at
`/opt/whisplay-swap/swapfile`. Buildroot activates it at boot through
`/etc/fstab`. On this 512 MiB board, moving infrequently used memory to swap
lets Linux keep more of Chromium's frequently accessed code in RAM. Run
`cat /proc/swaps` on the host to check that the file is active.

App Studio generates HTML apps in both interfaces. In LVGL mode, install the
Chromium and Xorg runtime below and restart the chatbot. By default, Chromium
starts in the background after LVGL starts. The Apps footer shows Loading with
an elapsed timer until Chromium connects, then Ready. If Chromium is still
starting when you open an app, the LVGL loading page offers Back.

To start Chromium only when you first open an HTML app, run
`whisplay configure` and choose **Coding → LVGL Chromium prewarm → Set false**.
You can also set the value directly in `.env`.
Restart the chatbot to apply it. The Apps footer shows Idle before that launch.

```dotenv
WHISPLAY_HAT_PLUS_CHROMIUM_PREWARM=false
```

### Optional Chromium checkpoint on Lyra

This feature requires a compatible kernel, ARMhf CRIU and the matching
ARMhf glibc library `/usr/local/lib/whisplay-clock.so` in the kiosk root.
Whisplay Lyra images built with this runtime include them and enable the feature.
Older SDK images lack the required kernel support. A source install defaults
to ordinary prewarming. To use the image settings, configure the following
values in `.env` and restart the chatbot.

```dotenv
WHISPLAY_HAT_PLUS_UI=lvgl
WHISPLAY_HAT_PLUS_CHROMIUM_PREWARM=true
WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT=true
```

**Use only with trusted local apps.** CRIU 4.1.1 cannot restore the nested
PID namespaces of Chromium's sandbox. The checkpoint browser runs with
`--no-sandbox` as the kiosk user, with no new privileges and separate PID,
IPC and network namespaces. This weakens isolation. A compromised renderer
could access files available to that user. The network relay permits only the
local app service. Direct external API requests are unavailable, including
origins normally allowed by `WHISPLAY_APP_API_ORIGINS`. Set the checkpoint
option to `false` and restart to use the standard sandbox and networking.

The first run needs at least 512 MiB free on the TF card and takes longer
than a cold start. It captures a blank renderer with a private virtual
display. Later boots reuse that snapshot. When the current uptime is
shorter than the saved uptime, the launcher offsets the browser's monotonic
clock and converts its absolute waits back to kernel time. This leaves
the system clock, LVGL, Wi-Fi and ordinary Chromium launches unchanged.
Changing the library or launcher rebuilds the snapshot on the next start.
### Browser time compensation

Linux uptime resets on reboot. A saved browser can still be waiting for frame
deadlines from the previous boot even while JavaScript callbacks run. The
helper records `time.monotonic_ns()` after CRIU finishes the dump. Before
each restore it writes the positive difference between saved and current
uptime, rounded up to seconds, to a read-only mapping for the browser. If
uptime has caught up, the offset is zero. The ARMhf library handles time32
and time64 calls and subtracts the offset from absolute monotonic condition
waits and sleeps. Relative waits and wall-clock time stay unchanged.
The host [time service](luckfox.md) is still needed for TLS.

After the restore probe repaints, LVGL connects the browser to the local
kiosk in the background. **Chromium · Ready** requires both registration
with the current chatbot and a repaint of the kiosk. Only selecting an app
loads its document. LVGL stays in front until that document reports ready.
The host log records CRIU completion and the time to find each probe window.
Window queries retry within a 60-second deadline for the saved window and
a 30-second deadline for the repaint response. A slow query can recover
while the restored process is still alive.
If the checks fail, the loading timer restarts for ordinary prewarming.
The snapshot excludes chatbot
state, Wi-Fi and the physical display. Web UI mode and on-demand launches
skip checkpointing entirely.

Missing capabilities, insufficient space and restore failures fall back to
ordinary prewarming. Check `/tmp/whisplay-kiosk.log` on the host. The private
checkpoint directory is `/opt/whisplay-debian/var/lib/whisplay-chromium`.
A failed generation is skipped for the rest of this boot. The next boot
retries automatically. To retry earlier, stop the kiosk, move the `failed`
marker aside and restart the kiosk. Keep these files private and local
to the device. Kernel or runtime changes trigger a new capture.

Inside a running app, swipe inward from the screen's left edge to show the
mask and the Exit button at the lower left. Exit returns to LVGL and leaves
Chromium running for the next app. Existing native app records remain on
disk. Generate a new HTML version to use one in App Studio.

To use the full Web interface, set `WHISPLAY_HAT_PLUS_UI=web` in `.env` and
restart the chatbot. The two interfaces use the same HTML app library.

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
