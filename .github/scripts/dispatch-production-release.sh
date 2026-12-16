#!/usr/bin/env bash
# Dispatches a production deployment of an already published ECR tag.
set -euo pipefail

case "${1-}" in
  global) workflow=deploy-prod.yml ;;
  cn) workflow=deploy-prod-cn.yml ;;
  *) echo "usage: dispatch-production-release.sh {global|cn} <release-tag>" >&2; exit 2 ;;
esac

tag="${2-}"
bash "$(dirname "$0")/cn-release/validate-tag.sh" "$tag"
exec gh workflow run "$workflow" --repo wiloon/enx --ref main --raw-field "tag=$tag"
