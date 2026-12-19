#!/usr/bin/env bash
# Exercise the shared build entry point with a failing ko invocation.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture/bin" "$fixture/cache" "$fixture/mod"
cat > "$fixture/bin/go" <<'GO'
#!/usr/bin/env bash
case "$1" in
  version) echo 'go version go1.27.5 linux/amd64' ;;
  run)
    if [ "$FAIL_BUILD" = 1 ]; then
      echo 'importpath is not `package main`' >&2
      exit 23
    fi
    echo 'ci.invalid/enx-api@sha256:example' ;;
  list)
    echo 'write module cache: no space left on device' >&2
    exit 1 ;;
  env)
    case "$2" in
      GOCACHE) echo "$GOCACHE" ;;
      GOMODCACHE) echo "$GOMODCACHE" ;;
      *) exit 2 ;;
    esac ;;
  *) exit 2 ;;
esac
GO
chmod +x "$fixture/bin/go"
export PATH="$fixture/bin:$PATH" GOCACHE="$fixture/cache" GOMODCACHE="$fixture/mod"
export ENX_IMAGE=ci.invalid/enx-api:test ENX_PUSH=0 ENX_IMAGE_REF_FILE="$fixture/ref"

export FAIL_BUILD=1
status=0
bash "$HERE/build.sh" > "$fixture/failure" 2>&1 || status=$?
[ "$status" = 23 ]
[ ! -e "$fixture/ref" ]
grep -q 'no space left on device' "$fixture/failure"
grep -q 'Filesystem' "$fixture/failure"
echo 'PASS: failed ko build preserves exit status and reports package and cache diagnostics'

export FAIL_BUILD=0
bash "$HERE/build.sh" > "$fixture/success" 2>&1
[ "$(cat "$fixture/ref")" = 'ci.invalid/enx-api@sha256:example' ]
if grep -q 'no space left on device' "$fixture/success"; then
  echo 'Unexpected package diagnostic on successful build' >&2
  exit 1
fi
echo 'PASS: successful ko build writes the image reference'
