#!/usr/bin/env bash
# Called by install_dependencies.sh on the stock Lyra Zero W Buildroot image.
set -euo pipefail
cd "$(dirname "$0")/.."
app=$(pwd -P)
[[ $EUID == 0 ]] || { echo "Run the Luckfox installer as root." >&2; exit 1; }
[[ -S /tmp/whisplay-daemon.sock ]] || { echo "Start whisplay-daemon before installing the chatbot." >&2; exit 1; }
# A source checkout has no compiled app or bundled runtime. Bootstrap it from
# the release before taking the inner installer lock (the main entry holds the maintenance lock).
if [[ ! -f luckfox-debian.tgz && ! -L .luckfox-root ]] &&
   [[ ! -x /opt/whisplay-debian/usr/local/bin/node || ! -s dist/index.js || ! -d node_modules ]]; then
    exec python3 "$app/scripts/update-luckfox.py" --install-release "$@"
fi
exec 9>/run/whisplay-chatbot-install.lock
flock -x 9
archive=luckfox-debian.tgz
if [[ -f "$archive" ]]; then
    read -r digest _ < "$archive.sha256"
    [[ "$digest" =~ ^[a-fA-F0-9]{64}$ ]]
    printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
    base=/opt/whisplay-chatbot-runtimes
    root="$base/$digest"
    if [[ ! -d "$root" ]]; then
        mkdir -p "$base"
        stage=$(mktemp -d "$base/.install-XXXXXX")
        trap 'rm -rf "$stage"' EXIT
        tar -xzf "$archive" -C "$stage"
        chroot "$stage" /usr/local/bin/node -e 'if (+process.versions.node.split(".")[0] < 22 || process.arch !== "arm") process.exit(1)'
        mv "$stage" "$root"
        trap - EXIT
    fi
elif [[ -L .luckfox-root ]]; then
    root=$(readlink -f .luckfox-root)
elif [[ -x /opt/whisplay-debian/usr/local/bin/node ]]; then
    root=/opt/whisplay-debian
else
    echo "Transfer the bundle built by packaging/luckfox/build-bundle.sh (see docs/luckfox.md)." >&2
    exit 1
fi
[[ -x "$root/usr/local/bin/node" ]]
ln -sfn "$root" .luckfox-root
if [[ ! -e .env ]]; then
    (umask 077; sed 's/^# WHISPLAY_HAT_MODEL=auto$/WHISPLAY_HAT_MODEL=hat/' .env.template > .env.new)
    mv .env.new .env
fi
runner="$app/scripts/luckfox-chroot.sh"
if [[ "${1:-}" == --build || ! -s dist/index.js || ! -d node_modules ]]; then
    bash "$runner" bash build.sh
fi
if grep -Eq "^[[:space:]]*WHISPLAY_HAT_PLUS_UI=[\"']?lvgl" .env && [[ ! -x native/whisplay-plus-lvgl/build/whisplay-plus-lvgl ]]; then
    bash "$runner" bash scripts/install-lvgl.sh
fi
bash "$runner" node scripts/register-whisplay-daemon-app.js --require-daemon
if [[ ! -e /usr/bin/whisplay && ! -L /usr/bin/whisplay ]]; then
    ln -sfn "$app/bin/whisplay" /usr/bin/whisplay
fi
echo "AI Chatbot registered. Select it in the Whisplay menu."
