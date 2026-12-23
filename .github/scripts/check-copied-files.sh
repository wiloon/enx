#!/usr/bin/env bash
# enx-ui and enx-chrome share no import (enx-ui's image builds from enx-ui/
# alone), so a few modules are copied from one into the other, in either
# direction. Fails when a copy and its original differ anywhere past the header
# comment that names the twin.
set -euo pipefail

cd "$(dirname "$0")/../.."

# "original copy" pairs, relative to the repo root.
PAIRS=(
  "enx-chrome/src/lib/pronunciation.ts enx-ui/src/lib/pronunciation.ts"
  "enx-chrome/src/lib/__tests__/pronunciation.test.ts enx-ui/src/lib/__tests__/pronunciation.test.ts"
  "enx-chrome/src/lib/phonetic.ts enx-ui/src/lib/phonetic.ts"
  "enx-chrome/e2e/timeout-scale.ts enx-ui/e2e/timeout-scale.ts"
  "enx-ui/e2e/metrics-reporter.ts enx-chrome/e2e/metrics-reporter.ts"
  "enx-ui/e2e/clerk-requests.ts enx-chrome/e2e/clerk-requests.ts"
  "enx-ui/src/lib/sentry/eventFilter.ts enx-chrome/src/lib/sentry/eventFilter.ts"
  "enx-chrome/src/lib/theme.ts enx-ui/src/lib/theme.ts"
  "enx-chrome/src/lib/themeRecord.ts enx-ui/src/lib/themeRecord.ts"
)

# Drops the header: every line up to the one that says "change both
# together.", then the blank or bare "//" lines after it.
strip_header() {
  awk '
    !done && /change both together\./ { done = 1; skipping = 1; next }
    !done { next }
    skipping && /^(\/\/)?[[:space:]]*$/ { next }
    { skipping = 0; print }
  ' "$1"
}

status=0
for pair in "${PAIRS[@]}"; do
  read -r original copy <<<"$pair"
  for f in "$original" "$copy"; do
    if ! grep -q 'change both together\.' "$f"; then
      echo "::error file=$f::header must name its twin and say \"change both together.\""
      status=1
    fi
  done
  if ! diff -u --label "$original" --label "$copy" \
    <(strip_header "$original") <(strip_header "$copy"); then
    echo "::error file=$copy::differs from $original; change both together"
    status=1
  fi
done
exit $status
