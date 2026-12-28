# Luckfox Lyra Zero W

## Prebuilt Whisplay HAT+ image

Download `lyra-whisplay-plus.img.xz` and its checksum from the
[release assets](https://github.com/PiSugar/whisplay-ai-chatbot/releases).
See the [Lyra image Wiki](https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Prebuilt-Image-Lyra-Whisplay-Plus)
for flashing, Wi-Fi and provider setup. The image starts chat in LVGL and
enables experimental Chromium quick restore for **trusted local HTML apps only**.
CRIU saves a blank browser on the card. On later boots a browser-only clock
offset compensates for uptime rollback so rendering can resume immediately.
The checkpoint browser disables Chromium's internal sandbox. See
[quick restore, time compensation and fallback](luckfox-hat-plus.md#optional-chromium-checkpoint-on-lyra)
before using apps. Set `WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT=false` for ordinary sandboxed prewarming.

## Stock Buildroot installation

For the 480×640 DSI touchscreen, follow [Whisplay HAT+ with LVGL on Lyra Zero W](luckfox-hat-plus.md). That guide uses the native LVGL interface and includes boot startup; Web is optional. The instructions below cover the SPI HAT and its daemon menu.

Use the stock Lyra Zero W Buildroot image with the Whisplay driver and daemon installed and running. The board needs Bash, root access and space under `/opt` for the application and Debian runtime.

From a fresh chatbot checkout, run `bash install_dependencies.sh` as root. The installer downloads the complete release and verifies its SHA-256 before applying it to the project directory. Use a clean checkout. The board needs HTTPS access, trusted CA certificates and a correct system clock. The default is the latest stable release, or the exact checked-out version tag when Git is available. Set `WHISPLAY_RELEASE_TAG=vX.Y.Z` to select a particular published version.

For offline installation, download `whisplay-ai-chatbot-luckfox.tar.gz` and its `.sha256` file from the [tagged release](https://github.com/PiSugar/whisplay-ai-chatbot/releases). Verify the download with `sha256sum -c whisplay-ai-chatbot-luckfox.tar.gz.sha256`.

To build from source instead, on a computer with Git, Bash, curl and Docker capable of running `linux/arm/v7` containers, run this from the chatbot checkout:

```bash
bash packaging/luckfox/build-bundle.sh
```

The bundle includes Node.js 22, Debian Bookworm audio and Python dependencies, fonts and the compiled chatbot. The build host needs internet access. Transfer the archive to the board, for example with `adb push whisplay-ai-chatbot-luckfox.tar.gz /opt/`. In a root shell on the board, run:

```bash
cd /opt
tar xzf whisplay-ai-chatbot-luckfox.tar.gz
cd whisplay-ai-chatbot
bash install_dependencies.sh
```

The installer checks the device-tree model and OS, verifies the bundled runtime, and registers **AI Chatbot** in the Whisplay menu. Re-running the installer reuses the verified runtime for that bundle. A fresh installation uses the template's test providers and SPI display setting. Existing `.env` settings are preserved.

Select **AI Chatbot** in the menu to launch it. Hold the main button, speak and release to test the recording flow. For real providers, run `bash bin/whisplay configure` in the project directory. Menu launches write to `chatbot.log`. To enable daemon autostart explicitly, run `bash startup.sh`.

## Updates and service management

Run `whisplay update` as root to download and verify the latest stable release. If `whisplay-ai-chatbot-luckfox.tar.gz` is present alongside the installed project, the updater uses that local bundle first. You can also pass the archive path, for example `whisplay update /opt/chatbot-next.tar.gz`. Allow free space for unpacking the bundle and installing its runtime. Use a bundle you built or trust.

The updater verifies the runtime before stopping the chatbot, replaces the application and compiled dependencies, and preserves local settings, plugins, knowledge and history. If the installer fails, the updater restores the previous application files and runtime link. An app running before the update is launched again.

Use `whisplay service status|start|stop|restart` for the daemon menu app and `whisplay service enable|disable` for autostart. The daemon has no menu removal API. Configuration, environment upgrades, knowledge indexing and plugin commands use the bundled Debian runtime.

## Bluetooth Wi-Fi setup on the prebuilt HAT+ image

The Buildroot host starts Sugar Wi-Fi Config at boot. Open the PiSugar client,
connect to `luckfox` with the default key `pisugar`, and enter the Wi-Fi
network name and password. The service applies the settings to `wlan0` and
saves them in `/etc/wpa_supplicant.conf` for the next boot.

## Wi-Fi antenna on Lyra Zero W

Whisplay Lyra images with `/etc/init.d/S34lyra-antenna` select the onboard
antenna at boot, before Wi-Fi power-on. The script checks the device-tree
model and drives GPIO55 (GPIO1_C7) high as described in the
[Luckfox antenna guide](https://wiki.luckfox.com/Luckfox-Lyra/Luckfox-Lyra-Zero-W/WIFI-BT).
Check `cat /sys/class/gpio/gpio55/value` for `1`. Updating the chatbot alone
does not install this Buildroot service.

To use an attached external antenna, run these commands as root over USB or
serial. Switching antennas can interrupt Wi-Fi. Renaming the script keeps
Buildroot from running it at the next boot.

```sh
cd /etc/init.d
./S34lyra-antenna stop && mv S34lyra-antenna disabled-lyra-antenna
```

To restore the onboard antenna immediately and at future boots:

```sh
cd /etc/init.d
mv disabled-lyra-antenna S34lyra-antenna && ./S34lyra-antenna start
```

## Automatic Wi-Fi recovery on Lyra

The Lyra image runs `/etc/init.d/S99whisplay-wifi` on the Buildroot host.
While `wlan0` is associated and has an IPv4 address and default route, the
service waits 15 seconds between ARP checks of the local gateway. Each check
sends up to two requests. Three consecutive failed checks on the same access
point, address and gateway trigger `wpa_cli -i wlan0 reassociate`. Further
attempts are separated by at least 120 seconds of system uptime.

This handles stalled reception even when the Wi-Fi icon is visible. DNS or
Internet outages alone do not trigger recovery. If the gateway itself stops
answering ARP, the service may also reconnect. It leaves BLE and saved Wi-Fi
credentials unchanged. To inspect the service or pause it for diagnostics:

```sh
/etc/init.d/S99whisplay-wifi status && echo running
grep whisplay-wifi /var/log/messages
/etc/init.d/S99whisplay-wifi stop
/etc/init.d/S99whisplay-wifi start
```

## Wi-Fi power saving on the stock Buildroot image

The tested AIC8800 USB driver (`aic8800_fdrv` 6.4.3.0 on Linux 6.1.99) accepts
`iw dev wlan0 set power_save off` without forwarding the change to its firmware.
Load the driver with the parameter using this command:

```sh
insmod /lib/modules/aic8800_fdrv.ko ps_on=0
```

For a driver that is already loaded, use the complete reload sequence below.
Check the actual loaded parameter with:

```sh
cat /sys/module/aic8800_fdrv/parameters/ps_on
```

`N` means disabled and `Y` means enabled. Run the following steps as root on
the Buildroot host. Use USB ADB or a serial console because reloading the driver
disconnects Wi-Fi.

### Apply immediately through USB or serial

To apply the parameter without rebooting, stop the existing supplicant, reload
the Wi-Fi module and reconnect using the saved network configuration:

```sh
(
    set -eu
    wpa_cli -i wlan0 terminate
    sleep 1
    rmmod aic8800_fdrv
    insmod /lib/modules/aic8800_fdrv.ko ps_on=0
    for i in $(seq 1 15); do
        test -e /sys/class/net/wlan0 && break
        sleep 1
    done
    test -e /sys/class/net/wlan0
    wpa_supplicant -B -i wlan0 -c /etc/wpa_supplicant.conf \
        -P /run/wpa_supplicant.wlan0.pid
    dhcpcd -n wlan0
    cat /sys/module/aic8800_fdrv/parameters/ps_on
)
```

Allow association and DHCP to finish, then check `wpa_cli -i wlan0 status`
and ping the default gateway shown by `ip route`.

### Keep the setting after reboot

The stock image loads the driver using `insmod` in
`/usr/bin/wifibt-init.sh`. Add an AIC8800 branch to its `do_insmod()` function.
First save the original script:

```sh
test -f /usr/bin/wifibt-init.sh.before-ps-off || \
    cp -p /usr/bin/wifibt-init.sh /usr/bin/wifibt-init.sh.before-ps-off
```

Replace the existing module-selection block inside that function with:

```sh
if [ "$1" = "rk960" ]; then
    insmod "$1.ko" fw_no_sleep=1
elif [ "$1" = "aic8800_fdrv" ]; then
    insmod "$1.ko" ps_on=0
else
    insmod "$1.ko"
fi
```

Check the shell syntax, then reboot to load the new parameter:

```sh
sh -n /usr/bin/wifibt-init.sh && sync && reboot
```

After boot, verify that `cat /sys/module/aic8800_fdrv/parameters/ps_on` prints
`N`. A `modprobe.d` setting alone is bypassed by this image's direct
`insmod` call.

To undo the persistent change, restore `/usr/bin/wifibt-init.sh.before-ps-off`
over `/usr/bin/wifibt-init.sh` and reboot.

Disabling firmware power saving is a mitigation for the observed connection
stalls. Idle first-packet delays around 500 ms persisted during testing, so
this setting alone has not established the full cause of intermittent loss.

### Receive reordering delay

A later stall occurred with `ps_on=N`, so disabling power saving alone did
not prevent the fault. The interface stayed associated and could scan, but its
RX packet counter stopped increasing. Reassociation restored data reception.

The same driver defaults to a 500 ms receive-reordering timeout. Reducing it
to 20 ms improved the observed idle first-packet latency. Apply this setting
immediately without disconnecting Wi-Fi:

```sh
echo 20 > /sys/module/aic8800_fdrv/parameters/reorder_timeout
cat /sys/module/aic8800_fdrv/parameters/reorder_timeout
```

To keep both settings at boot, use the following line in the AIC8800 branch
of `/usr/bin/wifibt-init.sh` described above:

```sh
insmod "$1.ko" ps_on=0 reorder_timeout=20
```

Restore the default timeout with `echo 500 > /sys/module/aic8800_fdrv/parameters/reorder_timeout`
and remove `reorder_timeout=20` from the boot script to undo this tuning.
The latency improvement has been measured. Prevention of the intermittent
receive stall still requires a longer run.

## Clock synchronization after boot

The tested Buildroot image resets its clock to 1970 after power loss. With that
clock, ASR fails with `certificate is not yet valid` and quickly returns to
idle even when recording and Wi-Fi work.

Install the supplied time service from the project directory as root on the
Buildroot host:

```sh
install -m 755 docs/luckfox-kiosk/S98whisplay-time /etc/init.d/S98whisplay-time
/etc/init.d/S98whisplay-time start
cat /tmp/whisplay-time.log
date -u
```

The service starts at boot and uses the image's `rdate` utility to fetch time
from `time-b-g.nist.gov` or `time.nist.gov` over TCP port 37. It retries
after 15 seconds when networking is unavailable and resynchronizes hourly
after success. Ensure the network permits DNS and outbound TCP port 37.
This corrects the Buildroot host clock shared by both Debian runtimes.

Wait for `Network time synchronized` in `/tmp/whisplay-time.log`, then confirm
that `date -u` shows the current UTC date and time. Synchronization is also
recorded in the system log under `whisplay-time`. To apply a changed service
script immediately:

```sh
/etc/init.d/S98whisplay-time restart
```

If synchronization fails, check the service log, Wi-Fi connectivity, DNS and
TCP port 37 access. The retry loop continues when the network becomes
available. To remove the service:

```sh
/etc/init.d/S98whisplay-time stop
rm /etc/init.d/S98whisplay-time
```
