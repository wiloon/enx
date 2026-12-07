#!/usr/bin/env bash
# Uploads <component>-<tag>.tar.zst to the tag-derived OSS key through the transfer
# acceleration endpoint with a parallel multipart upload. It only writes: no
# HEAD or read of the key first, so the write-only role suffices. The upload
# has a hard deadline (CN_UPLOAD_TIMEOUT_SECONDS, default 480; SIGKILL after
# CN_UPLOAD_KILL_GRACE_SECONDS, default 15, is inside that budget).
# Credentials come from the Aliyun credentials action's environment.
#   usage: upload-oss.sh <tag>
#   env:   CN_COMPONENT (default enx-ui), CN_ARCHIVE_DIR (default .)
set -euo pipefail

tag="${1:?usage: upload-oss.sh <tag>}"
bucket=xingyue-dalian-enx-releases

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
file=$(archive_file "$tag")
key=$(archive_key "$tag")

# The whole budget is the hard limit: SIGTERM at budget minus the grace, then
# SIGKILL at the budget, so an ossutil that ignores SIGTERM cannot outlive it.
budget="${CN_UPLOAD_TIMEOUT_SECONDS:-480}"
grace="${CN_UPLOAD_KILL_GRACE_SECONDS:-15}"
term=$((budget > grace ? budget - grace : 1))

timeout --kill-after="$grace" "$term" ossutil cp "$file" "oss://$bucket/$key" \
  --endpoint https://oss-accelerate.aliyuncs.com --region cn-hangzhou \
  --parallel 8 --part-size 16777216 --force
echo "uploaded oss://$bucket/$key"
