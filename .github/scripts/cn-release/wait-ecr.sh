#!/usr/bin/env bash
# Waits for $CN_ECR_REPOSITORY:<tag> in ECR and prints its manifest digest.
# Polls only while the tag is absent (ImageNotFoundException); any other
# registry error fails at once, and so does the deadline.
#   usage: wait-ecr.sh <tag>
#   env:   CN_ECR_REPOSITORY (default $CN_COMPONENT, else enx-ui), CN_ECR_WAIT_SECONDS (default 420),
#          CN_ECR_POLL_SECONDS (default 15), CN_ECR_KILL_GRACE_SECONDS (default 5,
#          inside the remaining budget)
set -uo pipefail

tag="${1:?usage: wait-ecr.sh <tag>}"
repo="${CN_ECR_REPOSITORY:-${CN_COMPONENT:-enx-ui}}"
wait_seconds="${CN_ECR_WAIT_SECONDS:-420}"
poll="${CN_ECR_POLL_SECONDS:-15}"
grace="${CN_ECR_KILL_GRACE_SECONDS:-5}"

# The deadline is wall-clock time from here, so slow AWS calls count too: each
# lookup is bounded by the time left, and a digest that arrives after the
# deadline is refused.
deadline=$(($(date +%s) + wait_seconds))
err_file="${TMPDIR:-/tmp}/wait-ecr.$$.err"
trap 'rm -f "$err_file"' EXIT

give_up() {
  printf 'error: image %s:%s did not appear in ECR within %ss; check the overseas build-ui job of this tag, then re-run failed jobs.\n' "$repo" "$tag" "$wait_seconds" >&2
  exit 1
}

while :; do
  remaining=$((deadline - $(date +%s)))
  [ "$remaining" -gt 0 ] || give_up
  # SIGTERM at remaining-grace, SIGKILL at remaining: termination, grace
  # included, ends inside the budget.
  # Both timers must be positive (--kill-after=0 disables SIGKILL), so with
  # under 2s left there is no room for a lookup: stop polling.
  [ "$remaining" -ge 2 ] || give_up
  lookup_grace=$grace
  [ "$lookup_grace" -lt "$remaining" ] || lookup_grace=$((remaining / 2))
  [ "$lookup_grace" -ge 1 ] || lookup_grace=1
  term=$((remaining - lookup_grace))
  [ "$term" -ge 1 ] || give_up
  out=$(timeout --kill-after="$lookup_grace" "$term" aws ecr describe-images --repository-name "$repo" \
    --image-ids "imageTag=$tag" --query 'imageDetails[0].imageDigest' \
    --output text 2>"$err_file")
  status=$?
  if [ "$status" -eq 124 ] || [ "$status" -eq 137 ]; then
    printf 'error: ECR lookup timed out for %s:%s (budget %ss)\n' "$repo" "$tag" "$wait_seconds" >&2
    exit 1
  fi
  [ "$(date +%s)" -le "$deadline" ] || give_up
  if [ "$status" -eq 0 ]; then
    case "$out" in
      sha256:*) printf '%s\n' "$out"; exit 0 ;;
      *) echo "error: ECR returned no digest for $repo:$tag (got '$out')" >&2; exit 1 ;;
    esac
  fi
  err=$(cat "$err_file")
  case "$err" in
    *ImageNotFoundException*) ;;
    *) printf 'error: ECR lookup of %s:%s failed: %s\n' "$repo" "$tag" "$err" >&2; exit 1 ;;
  esac
  [ $(($(date +%s) + poll)) -le "$deadline" ] || give_up
  echo "waiting for $repo:$tag to be published" >&2
  sleep "$poll"
done
