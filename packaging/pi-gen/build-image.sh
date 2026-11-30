#!/usr/bin/env bash
set -euo pipefail

packaging_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source_dir="$(cd "$packaging_dir/../.." && pwd)"
pigen_dir="$(realpath "$1")"
image_name="$2"
hostname="$image_name"

case "$image_name" in
  whisplay-basic) model=hat; profile=basic ;;
  whisplay-basic-plus) model=hat-plus; profile=basic; hostname=whisplay-plus-basic ;;
  whisplay-pi5-offline) model=hat; profile=offline ;;
  whisplay-pi5-offline-plus) model=hat-plus; profile=offline ;;
  *) echo "Unknown image: $image_name" >&2; exit 2 ;;
esac

compression=xz
if [ "$profile" = offline ]; then
  compression=gz
fi

case "$model" in
  hat) driver_ref="${WHISPLAY_HAT_DRIVER_VERSION:?}" ;;
  hat-plus) driver_ref="${WHISPLAY_PLUS_DRIVER_VERSION:?}" ;;
esac
u_boot_version="${WHISPLAY_UBOOT_VERSION:?}"

git -C "$pigen_dir" apply "$packaging_dir/pi-gen-docker.patch"
cp -R "$packaging_dir/basic/stage-whisplay" "$pigen_dir/"
if [ "$profile" = offline ]; then
  cp -R "$packaging_dir/offline" "$pigen_dir/stage-whisplay/02-offline"
fi
touch "$pigen_dir/stage2/SKIP_IMAGES" "$pigen_dir/stage3/SKIP_IMAGES"

revision="$(git -C "$source_dir" rev-parse HEAD)"
image_date="$(git -C "$source_dir" log -1 --format=%cs)"
{
  cat "$packaging_dir/basic/pi-gen.env"
  printf 'IMG_NAME=%q\nTARGET_HOSTNAME=%q\nIMG_FILENAME=%q\nARCHIVE_FILENAME=%q\n' \
    "$image_name" "$hostname" "$image_name" "$image_name"
  printf 'IMG_DATE=%q\nDEPLOY_COMPRESSION=%q\n' "$image_date" "$compression"
  printf 'export WHISPLAY_IMAGE_MODEL=%q\nWHISPLAY_IMAGE_PROFILE=%q\nWHISPLAY_DRIVER_REF=%q\n' \
    "$model" "$profile" "$driver_ref"
  printf 'export WHISPLAY_IMAGE_PROFILE WHISPLAY_DRIVER_REF\n'
  printf 'export WHISPLAY_CHATBOT_REPO=%q\n' "${GITHUB_SERVER_URL:?}/${GITHUB_REPOSITORY:?}.git"
  printf 'export WHISPLAY_CHATBOT_REF=%q\nWHISPLAY_CHATBOT_REVISION=%q\nWHISPLAY_RELEASE_VERSION=%q\n' \
    "${GITHUB_REF_NAME:?}" "$revision" "$GITHUB_REF_NAME"
  printf 'export WHISPLAY_CHATBOT_REVISION WHISPLAY_RELEASE_VERSION\n'
  power_manager="${WHISPLAY_POWER_MANAGER_VERSION:?}"
  printf 'export WHISPLAY_PISUGAR_VERSION=%q\n' "${power_manager#v}"
  printf 'export WHISPLAY_WIFI_RELEASE=%q\n' "download/${WHISPLAY_WIFI_VERSION:?}"
  printf 'export WHISPLAY_UBOOT_VERSION=%q\n' "$u_boot_version"
  printf 'export WHISPLAY_RECLAIM_EXPORT_ROOTFS=1\n'
} > "$pigen_dir/config"
bash -n "$pigen_dir/config"

if [ "${IMAGE_PREPARE_ONLY:-0}" = 1 ]; then
  exit 0
fi

(cd "$pigen_dir" && ./build-docker.sh)
"$packaging_dir/inspect-image.sh" "$pigen_dir/deploy" "$image_name" "$model" "$profile" "$revision" \
  "$driver_ref" "$u_boot_version"
