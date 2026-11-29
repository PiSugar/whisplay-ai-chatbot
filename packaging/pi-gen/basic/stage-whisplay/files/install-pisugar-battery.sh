#!/bin/bash
set -euo pipefail

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

arch="$(dpkg --print-architecture)"
source_dir="$work_dir/source"
driver_dir="$source_dir/pisugar-module/pisugar-battery"
revision=bd2f437ce978232dc1496c0dd7637b553304c8f9

# uname -r in the pi-gen chroot reports the build host's kernel.
shopt -s nullglob
kernel_dirs=(/lib/modules/*/)
if [ "${#kernel_dirs[@]}" -eq 0 ]; then
  echo "No kernel module directories found in image" >&2
  exit 1
fi

for kernel_dir in "${kernel_dirs[@]%/}"; do
  kernel_release="${kernel_dir##*/}"
  release_path="PiSugar/pisugar-kernel-module/releases/download/kernel-${kernel_release%%+*}"
  asset="pisugar-module_${kernel_release}_${arch}.tar.gz"
  module="$work_dir/pisugar_battery.ko"

  if curl -fsSL --retry 3 --connect-timeout 20 "https://github.com/$release_path/$asset" -o "$work_dir/$asset" ||
     curl -fsSL --retry 3 --connect-timeout 20 "https://repo.pisugar.uk/$release_path/$asset" -o "$work_dir/$asset"; then
    tar -xOzf "$work_dir/$asset" ./pisugar_battery.ko > "$module"
  else
    if [ ! -d "$kernel_dir/build" ]; then
      echo "Missing kernel headers for $kernel_release: $kernel_dir/build" >&2
      exit 1
    fi
    echo "Building PiSugar battery module for $kernel_release"
    if [ ! -d "$source_dir" ]; then
      git init -q "$source_dir"
      git -C "$source_dir" fetch --depth 1 https://github.com/PiSugar/pisugar-power-manager-rs.git "$revision"
      git -C "$source_dir" checkout --detach FETCH_HEAD
    fi
    make -C "$driver_dir" KERNEL_DIR="$kernel_dir/build" clean
    make -C "$driver_dir" KERNEL_DIR="$kernel_dir/build"
    module="$driver_dir/pisugar_battery.ko"
  fi

  vermagic="$(modinfo -F vermagic "$module")"
  if [ "${vermagic%% *}" != "$kernel_release" ]; then
    echo "PiSugar battery module ABI mismatch for $kernel_release: $vermagic" >&2
    exit 1
  fi
  install -D -m 0644 "$module" "$kernel_dir/extra/pisugar_battery.ko"
  depmod -a "$kernel_release"
done

# The driver needs I2C bus 1 to exist when its init function runs.
install -d -m 0755 /etc/udev/rules.d
cat > /etc/udev/rules.d/90-pisugar-battery.rules <<'EOF'
ACTION=="add", SUBSYSTEM=="i2c", KERNEL=="i2c-1", RUN{builtin}+="kmod load pisugar_battery"
EOF
