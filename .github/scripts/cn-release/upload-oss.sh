#!/usr/bin/env bash
# Uploads <component>-<tag>.tar.zst to the tag-derived OSS key through the transfer
# acceleration endpoint with a parallel multipart upload. It only writes: no
# HEAD or read of the key first, so the write-only role suffices. The upload
# has a hard deadline (CN_UPLOAD_TIMEOUT_SECONDS, default 480).
# Credentials come from the Aliyun credentials action's environment.
#   usage: upload-oss.sh <tag>
#   env:   CN_COMPONENT (default enx-ui), CN_ARCHIVE_DIR (default .)
set -euo pipefail

tag="${1:?usage: upload-oss.sh <tag>}"
dir="${CN_ARCHIVE_DIR:-.}"
component="${CN_COMPONENT:-enx-ui}"
bucket=xingyue-dalian-enx-releases
key="$component/$component-$tag.tar.zst"

timeout "${CN_UPLOAD_TIMEOUT_SECONDS:-480}" ossutil cp "$dir/$component-$tag.tar.zst" "oss://$bucket/$key" \
  --endpoint https://oss-accelerate.aliyuncs.com --region cn-hangzhou \
  --parallel 8 --part-size 16777216 --force
echo "uploaded oss://$bucket/$key"
