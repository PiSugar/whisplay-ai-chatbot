#!/bin/bash -e

target="${ROOTFS_DIR}/usr/local/lib/whisplay-offline"
install -d "$target"
install -m 0755 provision-offline.sh "$target/"
install -D -m 0755 launch.sh "${ROOTFS_DIR}/usr/local/bin/whisplay-offline-launch"
install -D -m 0644 ollama.service "${ROOTFS_DIR}/etc/systemd/system/ollama.service"

# Only stage-whisplay is exported. Its rootfs already contains the four base
# stages, so reclaim their copies before storing the offline model weights.
for stage in stage0 stage1 stage2 stage3; do
  rm -rf -- "${WORK_DIR:?}/$stage/rootfs"
done
