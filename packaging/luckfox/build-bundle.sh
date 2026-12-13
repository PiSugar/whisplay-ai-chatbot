#!/usr/bin/env bash
# Package project files from the working tree, excluding local configuration and runtime data.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
output=${1:-"$PWD/whisplay-ai-chatbot-luckfox.tar.gz"}
work=$(mktemp -d)
container=
cleanup() {
    if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
    rm -rf "$work"
}
trap cleanup EXIT
(
    cd "$repo"
    git ls-files -z | while IFS= read -r -d '' file; do
        if [[ -f "$file" || -L "$file" ]]; then printf '%s\0' "$file"; fi
    done | COPYFILE_DISABLE=1 tar -cf "$work/source.tar" --null -T -
)
assets=https://storage.whisplay.ai/whisplay-ai-chatbot
curl -fLSs --retry 3 "$assets/NotoSansSC-Bold.ttf" -o "$work/font.ttf"
curl -fLSs --retry 3 "$assets/emoji_svg.zip" -o "$work/emoji.zip"
curl -fLSs --retry 3 https://github.com/lvgl/lvgl/archive/refs/tags/v9.2.2.tar.gz -o "$work/lvgl.tar.gz"
docker build --platform linux/arm/v7 -t whisplay-chatbot-luckfox:bookworm "$repo/packaging/luckfox"
container=$(docker create --platform linux/arm/v7 -v whisplay-chatbot-yarn-armv7:/usr/local/share/.cache/yarn whisplay-chatbot-luckfox:bookworm sleep infinity)
docker start "$container" >/dev/null
docker exec "$container" sh -ec 'test "$(dpkg --print-architecture)" = armhf && test "$(node -p process.arch)" = arm'
docker cp "$work/lvgl.tar.gz" "$container:/tmp/lvgl.tar.gz"
docker cp "$work/font.ttf" "$container:/tmp/font.ttf"
docker cp "$work/emoji.zip" "$container:/tmp/emoji.zip"
docker cp "$work/source.tar" "$container:/tmp/whisplay-source.tar"
# Keep Docker's mounted resolver files and the application outside the OS archive.
docker exec "$container" tar -C / --one-file-system --exclude=etc/resolv.conf --exclude=etc/hostname \
    --exclude=etc/hosts -cf - bin sbin lib usr etc var opt root home run | gzip -1 > "$work/luckfox-debian.tgz"
docker exec -e "NPM_REGISTRY=${NPM_REGISTRY:-https://registry.npmjs.org}" "$container" bash -ec '
    mkdir -p /work/whisplay-ai-chatbot
    cd /work/whisplay-ai-chatbot
    tar xf /tmp/whisplay-source.tar
    cp .env.template .env
    bash build.sh
    apt-get -o Acquire::Retries=3 update
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        build-essential cmake pkg-config patch libdrm-dev libfreetype6-dev libjson-c-dev libjpeg62-turbo-dev
    mkdir -p native/whisplay-plus-lvgl/build
    tar xzf /tmp/lvgl.tar.gz -C native/whisplay-plus-lvgl/build
    LVGL_BUILD_JOBS=2 bash native/whisplay-plus-lvgl/build.sh
    (cd packaging/lyra/chromium && sh build-clock.sh && rm clock.o time64.o)
    rm -rf native/whisplay-plus-lvgl/build/cmake native/whisplay-plus-lvgl/build/lvgl-9.2.2
    rm .env
    cp /tmp/font.ttf python/NotoSansSC-Bold.ttf
    unzip -qo /tmp/emoji.zip -d python
    test -d python/emoji_svg && test -s dist/index.js
'
docker cp "$work/luckfox-debian.tgz" "$container:/work/whisplay-ai-chatbot/"
docker exec "$container" sh -ec 'cd /work/whisplay-ai-chatbot && sha256sum luckfox-debian.tgz > luckfox-debian.tgz.sha256'
docker exec "$container" tar czf - -C /work whisplay-ai-chatbot > "$work/bundle.tgz"
gzip -t "$work/bundle.tgz"
mv "$work/bundle.tgz" "$output"
echo "Luckfox bundle: $output"
