#!/usr/bin/env bash
# Tests for check-module-doc-refs.py, run against a throwaway git repository in
# the system temp dir: `bash .github/scripts/__tests__/check-module-doc-refs.test.sh`.
# Each case writes a module doc into the repository and runs the checker on it
# from the repository root.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
checker="$root/.github/scripts/check-module-doc-refs.py"

failures=0
name=""
# shellcheck source=assert.sh
. "$here/assert.sh"

repo=$(mktemp -d "${TMPDIR:-/tmp}/check-module-doc-refs-test.XXXXXX")
trap 'rm -rf "$repo"' EXIT
mkdir -p "$repo/api/dictionary" "$repo/ui/src/__tests__" "$repo/docs/modules"
cat >"$repo/api/dictionary/resolve.go" <<'GO'
package dictionary

type Service struct{}

func (s *Service) Resolve() {}

func findCached() {}
GO
cat >"$repo/api/dictionary/resolve_test.go" <<'GO'
package dictionary

func TestResolveHitIsCached() {}
GO
cat >"$repo/ui/src/lookup.ts" <<'TS'
export const createLookupFlow = () => {}
TS
cat >"$repo/ui/src/__tests__/lookup.test.ts" <<'TS'
describe('lookup', () => {
  it('reads once', () => {})
  it('records once per submission', () => {})
})
TS
echo '# Other' >"$repo/docs/modules/other.md"
git -C "$repo" init -q
git -C "$repo" add -A

# run_checker writes stdin to docs/modules/m.md and runs the checker on it.
# Sets $out and $status.
run_checker() {
  cat >"$repo/docs/modules/m.md"
  status=0
  out=$(cd "$repo" && python3 -I "$checker" docs/modules/m.md 2>&1) || status=$?
}

name="a doc whose every reference resolves passes"
run_checker <<'MD'
`Service.Resolve` and `findCached` in `api/dictionary/resolve.go` read the cache;
`createLookupFlow` (`ui/src/lookup.ts`) records once. See [other](other.md).
Tests: `api/dictionary/resolve_test.go` (`TestResolveHitIsCached`),
`ui/src/__tests__/lookup.test.ts` ("records once per submission", line 3).
MD
if [ "$status" -eq 0 ]; then pass; else fail "exit $status, output: $out"; fi

# expect_missing checks the last run failed and reported $1.
expect_missing() {
  if [ "$status" -eq 0 ]; then
    fail "exit 0, expected a failure. Output: $out"
  elif ! grep -qF -- "$1" <<<"$out"; then
    fail "output does not report '$1': $out"
  else
    pass
  fi
}

name="a path that does not exist is reported"
run_checker <<'MD'
The cache lives in `api/dictionary/cache.go`.
MD
expect_missing "MISSING path api/dictionary/cache.go"

name="a relative link that does not resolve is reported"
run_checker <<'MD'
Quota rules: [lookup-quota.md](lookup-quota.md#limits).
MD
expect_missing "MISSING link lookup-quota.md"

name="a symbol cited as \`A\`, \`B\` in \`path\` but not in that file is reported"
run_checker <<'MD'
`Service.Resolve`, `createLookupFlow` in `api/dictionary/resolve.go`.
MD
expect_missing "MISSING symbol createLookupFlow in api/dictionary/resolve.go"

name="a test cited as in \`path\`: \`A\`, \`B\` but not in that file is reported"
run_checker <<'MD'
| Resolve | in `api/dictionary/resolve_test.go`: `TestResolveHitIsCached`, `TestResolveMissIsCached` |
MD
expect_missing "MISSING symbol TestResolveMissIsCached in api/dictionary/resolve_test.go"

name="a symbol cited as \`path\` (\`A\`, \`B\`) but not in that file is reported"
run_checker <<'MD'
Tests: `api/dictionary/resolve_test.go` (`TestResolveHitIsCached`, `findStale`).
MD
expect_missing "MISSING symbol findStale in api/dictionary/resolve_test.go"

name="a symbol cited as \`A\` (\`path\`) but not in that file is reported"
run_checker <<'MD'
`findCached` (`ui/src/lookup.ts`) reads the cache.
MD
expect_missing "MISSING symbol findCached in ui/src/lookup.ts"

name="a test cited by name and line but not at that line is reported"
run_checker <<'MD'
`ui/src/__tests__/lookup.test.ts` ("reads once", line 3).
MD
expect_missing 'MISSING test "reads once" at ui/src/__tests__/lookup.test.ts:3'

[ "$failures" -eq 0 ] || exit 1
