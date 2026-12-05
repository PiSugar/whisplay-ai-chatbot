#!/usr/bin/env bash
set -euo pipefail
app=$(cd "$(dirname "$0")/.." && pwd -P)
[[ -L "$app/.luckfox-root" ]] || { echo "Run bash install_dependencies.sh first." >&2; exit 1; }
root=$(readlink -f "$app/.luckfox-root")
[[ -x "$root/usr/local/bin/node" ]] || { echo "Run bash install_dependencies.sh first." >&2; exit 1; }
(
    flock -x 9
    for path in /dev /proc /sys /tmp "$app"; do
        mkdir -p "$root$path"
        if ! mountpoint -q "$root$path"; then
            mount --bind "$path" "$root$path"
        fi
    done
    # Buildroot's DHCP client replaces /tmp/resolv.conf after Wi-Fi connects.
    # The runtime shares /tmp, so keep following that file across lease changes.
    # BusyBox readlink -f fails while this DHCP-created target is absent.
    # Recognize the stock link itself so offline/early boot can still start UI.
    resolver_link=$(readlink /etc/resolv.conf || true)
    if [[ "$resolver_link" == ../tmp/resolv.conf || "$resolver_link" == /tmp/resolv.conf ||
          $(readlink -f /etc/resolv.conf || true) == /tmp/resolv.conf ]]; then
        ln -sfn ../tmp/resolv.conf "$root/etc/resolv.conf"
    else
        if [[ -L "$root/etc/resolv.conf" ]]; then unlink "$root/etc/resolv.conf"; fi
        cp /etc/resolv.conf "$root/etc/resolv.conf"
    fi
    cp /etc/hosts "$root/etc/hosts"
    if [[ -f /etc/asound.conf ]]; then cp /etc/asound.conf "$root/etc/asound.conf"; fi
) 9>/run/whisplay-chatbot-mount.lock
exec chroot "$root" /usr/bin/env -u PYTHONPATH -u LD_LIBRARY_PATH -u NODE_PATH \
    WHISPLAY_LUCKFOX_CHROOT=1 HOME=/root PATH=/usr/local/bin:/usr/bin:/bin /bin/bash -c 'cd "$1" || exit 1; shift; exec "$@"' bash "$app" "$@"
