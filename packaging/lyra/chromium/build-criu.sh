#!/bin/bash
# Run in a clean Debian bookworm armhf builder. This CRIU is for Lyra only.
set -euo pipefail
test "$(dpkg --print-architecture)" = armhf
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends curl ca-certificates build-essential pkg-config \
    libprotobuf-c-dev protobuf-c-compiler protobuf-compiler python3-protobuf libnl-3-dev \
    libnet1-dev libcap-dev libgnutls28-dev libnftables-dev libaio-dev libbsd-dev \
    libseccomp-dev libnl-route-3-dev libcap2-bin libprotobuf-dev libdrm-dev libelf-dev \
    uuid-dev python3-yaml
work=$(mktemp -d)
cd "$work"
curl -fsSL --retry 3 https://codeload.github.com/checkpoint-restore/criu/tar.gz/refs/tags/v4.1.1 -o criu.tar.gz
echo 'a5338fe696395843543e6e09c85ccaf36614bf172c26fe8506191b7b930d2dae  criu.tar.gz' | sha256sum -c -
tar xf criu.tar.gz
cd criu-4.1.1
# Upstream probes only 1 GiB increments. ARM VMSPLIT_3G_OPT uses
# PAGE_OFFSET (0xb0000000) minus 16 MiB, per arch/arm/include/asm/memory.h.
sed -i '/^unsigned long compel_task_size(void)$/,/^}/c\unsigned long compel_task_size(void) { return 0xaf000000UL; }' compel/arch/arm/src/lib/infect.c
grep -q 'return 0xaf000000UL;' compel/arch/arm/src/lib/infect.c
make -j6 criu
install -Ds -m755 criu/criu /out/criu
