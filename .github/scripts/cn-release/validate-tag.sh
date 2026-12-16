#!/usr/bin/env bash
# Fails unless $1 is an ENX release tag the China host's forced command also accepts
# (xingyue-dalian-infra): ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$
# The tag arrives as data in "$1", never interpolated into shell source.
set -euo pipefail

tag="${1-}"
if [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
  exit 0
fi
printf 'error: "%s" is not a valid release tag (want vMAJOR.MINOR.PATCH[-prerelease]); no ECR, OSS or SSH work was started.\n' "${tag//[^[:print:]]/?}" >&2
exit 1
