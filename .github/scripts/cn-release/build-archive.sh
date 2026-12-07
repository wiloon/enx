#!/usr/bin/env bash
# Copies the image at <digest> into a docker-archive tagged <component>:<tag>,
# zstd-compresses it and prints the SHA-256 of the compressed file.
#   usage: build-archive.sh <tag> <digest>
#   env:   CN_COMPONENT (default enx-ui), CN_IMAGE (registry/repository), CN_ARCHIVE_DIR (default .)
# Output file: $CN_ARCHIVE_DIR/<component>-<tag>.tar.zst
set -euo pipefail

tag="${1:?usage: build-archive.sh <tag> <digest>}"
digest="${2:?usage: build-archive.sh <tag> <digest>}"
image="${CN_IMAGE:?CN_IMAGE is required}"
component="${CN_COMPONENT:-enx-ui}"

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
out=$(archive_file "$tag")
tar_file="${out%.zst}"
rm -f "$tar_file" "$out"

password=$(aws ecr get-login-password)
skopeo copy --src-creds "AWS:$password" \
  "docker://$image@$digest" "docker-archive:$tar_file:$component:$tag" >&2
zstd -q -T0 -f --rm "$tar_file" -o "$out" >&2
sha256sum "$out" | cut -d' ' -f1
