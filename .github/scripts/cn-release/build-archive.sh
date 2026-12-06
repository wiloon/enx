#!/usr/bin/env bash
# Copies the image at <digest> into a docker-archive tagged enx-ui:<tag>,
# zstd-compresses it and prints the SHA-256 of the compressed file.
#   usage: build-archive.sh <tag> <digest>
#   env:   CN_UI_IMAGE (registry/repository), CN_ARCHIVE_DIR (default .)
# Output file: $CN_ARCHIVE_DIR/enx-ui-<tag>.tar.zst
set -euo pipefail

tag="${1:?usage: build-archive.sh <tag> <digest>}"
digest="${2:?usage: build-archive.sh <tag> <digest>}"
image="${CN_UI_IMAGE:?CN_UI_IMAGE is required}"
dir="${CN_ARCHIVE_DIR:-.}"

tar_file="$dir/enx-ui-$tag.tar"
out="$dir/enx-ui-$tag.tar.zst"
rm -f "$tar_file" "$out"

password=$(aws ecr get-login-password)
skopeo copy --src-creds "AWS:$password" \
  "docker://$image@$digest" "docker-archive:$tar_file:enx-ui:$tag" >&2
zstd -q -T0 -f --rm "$tar_file" -o "$out" >&2
sha256sum "$out" | cut -d' ' -f1
