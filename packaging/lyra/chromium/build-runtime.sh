#!/bin/bash
# Reuse the Buildroot userspace. Only build the replacement kernel and tools.
set -euo pipefail
out=$PWD/checkpoint-runtime
mkdir -p "$out"
work=$(mktemp -d)
trap 'sudo rm -rf -- "$work"' EXIT
sdk=$work/sdk.tar.gz
curl -fsSL --retry 3 https://img-storage.pisugar.uk/Luckfox_Lyra_SDK_202610.tar.gz -o "$sdk"
echo "74f1379cbf4968f566b3a5385010ead076cc65bbee838b83e72a5f996494b3c9  $sdk" | sha256sum -c -
tar -xzf "$sdk" -C "$work" --wildcards --no-anchored \
    '.repo/projects/kernel-6.1.git/*' '.repo/projects/external/rkwifibt.git/*' \
    '.repo/project-objects/rk/kernel.git/*' '.repo/project-objects/linux/external/rkwifibt.git/*'
projects=$(dirname "$(find "$work" -path "*/.repo/projects/kernel-6.1.git" -type d -print -quit)")
mkdir "$work/kernel"
git --git-dir="$projects/kernel-6.1.git" archive 1e631165 | tar -C "$work/kernel" -xf -
git --git-dir="$projects/external/rkwifibt.git" archive 223f2479 drivers/aic8800 | tar -C "$work" -xf -
cp -R driver/luckfox/sound "$work/sound"
docker run --rm -v "$work/kernel:/kernel" -v "$work/drivers:/drivers" -v "$work/sound:/sound" \
    -v "$PWD/chromium:/scripts:ro" -v "$out:/out" debian:bookworm bash -ec '
    apt-get update
    apt-get install -y --no-install-recommends build-essential gcc-arm-linux-gnueabihf flex bison bc libssl-dev libelf-dev lz4 kmod python3 rsync device-tree-compiler cpio git
    bash /scripts/kernel.sh
    unlink /out/lib/modules/*/source
    unlink /out/lib/modules/*/build'
docker run --rm --platform linux/arm/v7 -v "$PWD/chromium:/scripts:ro" -v "$out:/out" \
    debian:bookworm bash /scripts/build-criu.sh
cd "$out"
find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
