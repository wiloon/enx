#!/usr/bin/env bash
# Waits for $CN_ECR_REPOSITORY:<tag> in ECR and prints its manifest digest.
# Polls only while the tag is absent (ImageNotFoundException); any other
# registry error fails at once, and so does the deadline.
#   usage: wait-ecr.sh <tag>
#   env:   CN_ECR_REPOSITORY (default $CN_COMPONENT, else enx-ui), CN_ECR_WAIT_SECONDS (default 420),
#          CN_ECR_POLL_SECONDS (default 15)
set -uo pipefail

tag="${1:?usage: wait-ecr.sh <tag>}"
repo="${CN_ECR_REPOSITORY:-${CN_COMPONENT:-enx-ui}}"
wait_seconds="${CN_ECR_WAIT_SECONDS:-420}"
poll="${CN_ECR_POLL_SECONDS:-15}"

waited=0
while :; do
  if out=$(aws ecr describe-images --repository-name "$repo" \
    --image-ids "imageTag=$tag" --query 'imageDetails[0].imageDigest' \
    --output text 2>"${TMPDIR:-/tmp}/wait-ecr.$$.err"); then
    rm -f "${TMPDIR:-/tmp}/wait-ecr.$$.err"
    case "$out" in
      sha256:*) printf '%s\n' "$out"; exit 0 ;;
      *) echo "error: ECR returned no digest for $repo:$tag (got '$out')" >&2; exit 1 ;;
    esac
  fi
  err=$(cat "${TMPDIR:-/tmp}/wait-ecr.$$.err")
  rm -f "${TMPDIR:-/tmp}/wait-ecr.$$.err"
  case "$err" in
    *ImageNotFoundException*) ;;
    *) printf 'error: ECR lookup of %s:%s failed: %s\n' "$repo" "$tag" "$err" >&2; exit 1 ;;
  esac
  if [ $((waited + poll)) -gt "$wait_seconds" ]; then
    printf 'error: image %s:%s did not appear in ECR within %ss; check the overseas build-ui job of this tag, then re-run failed jobs.\n' "$repo" "$tag" "$wait_seconds" >&2
    exit 1
  fi
  echo "waiting for $repo:$tag to be published (${waited}s)" >&2
  sleep "$poll"
  waited=$((waited + poll))
done
