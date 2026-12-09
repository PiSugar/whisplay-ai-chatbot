#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
if [[ ! -d build/lvgl-9.2.2 ]]; then
    curl -fLSs --retry 3 https://github.com/lvgl/lvgl/archive/refs/tags/v9.2.2.tar.gz -o build/lvgl.tar.gz
    tar xzf build/lvgl.tar.gz -C build
fi
if ! grep -q whisplay_drm_capture build/lvgl-9.2.2/src/drivers/display/drm/lv_linux_drm.c; then
    patch -d build/lvgl-9.2.2 -p1 < drm-rotation.patch
fi
cmake -S . -B build/cmake -DLVGL_SOURCE_DIR="$PWD/build/lvgl-9.2.2" -DCMAKE_BUILD_TYPE=Release
cmake --build build/cmake --target whisplay-plus-lvgl -j "${LVGL_BUILD_JOBS:-2}"
cp build/cmake/whisplay-plus-lvgl build/whisplay-plus-lvgl
