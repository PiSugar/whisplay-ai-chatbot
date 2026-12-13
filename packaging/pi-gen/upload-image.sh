#!/usr/bin/env bash
set -euo pipefail

cd "$1"
name="$2"
metadata="$name.os.json"
if [[ "$name" == lyra-whisplay-plus ]]; then
  archive="$name.img.xz"
  stat -c %s "$archive" > "$name.size"
  sidecars=("$archive.sha256" "$name.info")
else
  archive="$(jq -er .image_filename "$metadata")"
  test "$(stat -c %s "$archive")" -eq "$(jq -er .image_download_size "$metadata")"
  sidecars=("$archive.sha256" "$name.os.json" "$name.info" "$name.software.env")
fi
case "$archive" in
  "$name.img.xz"|"$name.img.gz") ;;
  *) echo "Unexpected archive: $archive" >&2; exit 1 ;;
esac
tag="${RELEASE_TAG:?}"
size="$(stat -c %s "$archive")"
manifest="$name.assets.tsv"
: > "$manifest"

if [ -f "$name.img.bmap" ]; then sidecars+=("$name.img.bmap"); fi

if [ "$size" -ge 2147483648 ]; then
  export RELEASE_TAG PART_CHECKSUMS="$archive.parts.sha256" ASSET_MANIFEST="$manifest"
  : > "$PART_CHECKSUMS"
  # Keep only the current part on disk during the upload.
  split -b 1900M --numeric-suffixes=1 -a 2 --filter='
    set -e
    cat > "$FILE"
    sha256sum "$FILE" >> "$PART_CHECKSUMS"
    for attempt in 1 2 3; do
      if gh release upload "$RELEASE_TAG" "$FILE" --clobber; then
        printf "%s\t%s\n" "$FILE" "$(stat -c %s "$FILE")" >> "$ASSET_MANIFEST"
        rm -- "$FILE"
        exit 0
      fi
      sleep 15
    done
    exit 1
  ' "$archive" "$archive.part-"
  sidecars+=("$PART_CHECKSUMS")
else
  sidecars+=("$archive")
fi

gh release upload "$tag" --clobber "${sidecars[@]}"
for asset in "${sidecars[@]}"; do
  printf '%s\t%s\n' "$asset" "$(stat -c %s "$asset")" >> "$manifest"
done

# Remove obsolete layouts for this image when re-running the same tag.
uploaded="$(gh release view "$tag" --json assets --jq '.assets[].name')"
expected="$(cut -f1 "$manifest")"
while IFS= read -r old; do
  case "$old" in
    "$name".img.xz|"$name".img.gz|"$name".img.xz.sha256|"$name".img.gz.sha256|\
    "$name".img.xz.parts.sha256|"$name".img.gz.parts.sha256|\
    "$name".img.xz.part-[0-9][0-9]|"$name".img.gz.part-[0-9][0-9]|"$name".img.bmap)
      if ! grep -Fxq -- "$old" <<< "$expected"; then
        gh release delete-asset "$tag" "$old" --yes
      fi
      ;;
  esac
done <<< "$uploaded"
