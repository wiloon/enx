#!/usr/bin/env bash
# Runtime-config smoke test for enx-ui.
#
# enx-ui is built ONCE and configured at runtime (see src/lib/runtimeEnv.ts):
# the Clerk publishable key, extension id, API host and site URL come from the
# container's environment, never from `next build`. Unit tests cannot see a
# regression here -- a stray build-time fallback (e.g. clerkMiddleware()
# reading NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) works on any machine that has a
# .env file and only dies in the real image. That is how 42b5b8b took the
# homelab site down ("Missing publishableKey" on every request -> 500 -> 503).
#
# This script starts the PRODUCTION server with ONLY runtime variables and
# checks that a request to / succeeds and that the values it was given are the
# ones being served. The key and extension id are deliberately fake and
# distinctive, so they cannot come from a developer's .env.local.
#
# Modes:
#   scripts/smoke-runtime.sh                       # run .next/standalone (run `pnpm build` first)
#   SMOKE_IMAGE=enx-ui:smoke scripts/smoke-runtime.sh   # run a built container image (CI)
#
# Env: SMOKE_PORT (default 3999), SMOKE_TIMEOUT seconds to wait for the server
# (default 120), CONTAINER_CLI (docker|podman, image mode only), SMOKE_VERSION
# the ENX_VERSION the image was built with (#51): checked in the served HTML;
# never passed to the container, so it must come from the image itself
# (standalone mode sets it, standing in for the image's launch env).
set -euo pipefail

PORT="${SMOKE_PORT:-3999}"
TIMEOUT="${SMOKE_TIMEOUT:-120}"
URL="http://127.0.0.1:${PORT}/"

# A Clerk publishable key is "pk_test_" + base64("<frontend-api-host>$").
PK="pk_test_$(printf '%s$' 'smoke-test.clerk.accounts.dev' | base64 | tr -d '=\n')"
SK="sk_test_smoke_placeholder_not_a_real_key"
EXT_ID="smokesmokesmokesmokesmokesmokesm"
API_BASE_URL="https://api.smoke.invalid"
SITE_URL="https://smoke.invalid"

LOG="$(mktemp)"
BODY="$(mktemp)"
PID=""
CID=""
DISCOVERY_PID=""
DISCOVERY_LOG="$(mktemp)"
CLI="${CONTAINER_CLI:-}"

cleanup() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null || true
  [ -n "$CID" ] && "$CLI" rm -f "$CID" >/dev/null 2>&1 || true
  [ -n "$DISCOVERY_PID" ] && kill "$DISCOVERY_PID" 2>/dev/null || true
  rm -f "$LOG" "$BODY" "$DISCOVERY_LOG"
}
trap cleanup EXIT

fail() {
  echo "❌ smoke: $*" >&2
  echo "----- server log -----" >&2
  if [ -n "$CID" ]; then "$CLI" logs "$CID" >&2 2>&1 || true; else cat "$LOG" >&2; fi
  exit 1
}

if [ -n "${SMOKE_IMAGE:-}" ]; then
  if [ -z "$CLI" ]; then
    CLI="$(command -v docker || command -v podman || true)"
    [ -n "$CLI" ] || { echo "❌ smoke: SMOKE_IMAGE set but neither docker nor podman found" >&2; exit 1; }
  fi
else
  cd "$(dirname "$0")/.."
  # The same launcher the image runs (ADR-036, ADR-108): it validates
  # AUTH_PROVIDER and the UI language settings, then loads server.js from the
  # working directory.
  LAUNCHER="$PWD/scripts/launch.mjs"
  [ -f .next/standalone/server.js ] || { echo "❌ smoke: .next/standalone/server.js missing -- run 'pnpm build' first" >&2; exit 1; }
fi

# Starts the server under test with the runtime variables below plus the extra
# NAME=VALUE settings given as arguments (empty values included).
start_server() {
  if [ -n "${SMOKE_IMAGE:-}" ]; then
    local extra=() kv
    for kv in "$@"; do extra+=(-e "$kv"); done
    echo "▶ smoke: image ${SMOKE_IMAGE} (runtime env only) $*"
    CID="$("$CLI" run -d -p "127.0.0.1:${PORT}:3000" \
      -e CLERK_PUBLISHABLE_KEY="$PK" -e CLERK_SECRET_KEY="$SK" \
      -e API_BASE_URL="$API_BASE_URL" -e SITE_URL="$SITE_URL" \
      -e ENX_EXTENSION_ID="$EXT_ID" \
      ${extra[@]+"${extra[@]}"} \
      "$SMOKE_IMAGE")"
  else
    echo "▶ smoke: .next/standalone (runtime env only, scrubbed environment) $*"
    # `env -i` + a cwd without any .env file: nothing but the variables below.
    # HOSTNAME is left unset on purpose: pinning it to 127.0.0.1 makes Next's
    # internal same-origin proxy fail (500 / connection refused) -- a quirk of
    # this harness, not of the app.
    (cd .next/standalone && exec env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
      NODE_ENV=production PORT="$PORT" \
      CLERK_PUBLISHABLE_KEY="$PK" CLERK_SECRET_KEY="$SK" \
      API_BASE_URL="$API_BASE_URL" SITE_URL="$SITE_URL" \
      ENX_EXTENSION_ID="$EXT_ID" ENX_VERSION="${SMOKE_VERSION:-}" \
      "$@" \
      node "$LAUNCHER") >"$LOG" 2>&1 &
    PID=$!
  fi
}

stop_server() {
  if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; PID=""; fi
  if [ -n "$CID" ]; then "$CLI" rm -f "$CID" >/dev/null 2>&1 || true; CID=""; fi
}

# Wait for the first successful response. A 5xx is kept polling only until the
# deadline: a server that is up but broken must fail, not hang.
wait_for_server() {
  code="000"
  local deadline=$((SECONDS + TIMEOUT))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ -n "$PID" ] && ! kill -0 "$PID" 2>/dev/null; then
      fail "server exited before answering"
    fi
    code="$(curl -s -o "$BODY" -w '%{http_code}' -m 10 "$URL" || true)"
    [ "$code" = "200" ] && break
    sleep 1
  done
  [ "$code" = "200" ] || fail "GET / returned HTTP ${code} after ${TIMEOUT}s (want 200)"
}

# ADR-117: the source map upload token is build-only, and neither the maps nor
# the build-only Sentry tooling may ship in the image. Checked on the image
# itself, before any server starts.
if [ -n "${SMOKE_IMAGE:-}" ]; then
  if "$CLI" image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$SMOKE_IMAGE" \
    | grep -q '^SENTRY_AUTH_TOKEN='; then
    fail "the image env carries SENTRY_AUTH_TOKEN"
  fi
  # The run image has no `find` (ADR-055), so the filesystem is listed from the
  # host: create (never start) a container, export it and list the tar. Any
  # failure of that listing fails the script; it is never read as "empty".
  # The app lives in /workspace/app (ENX_APP_DIR in cnb/docker-build.sh).
  listing="$(mktemp)"
  lcid="$("$CLI" create "$SMOKE_IMAGE" /bin/true)" \
    || fail "could not create a container from ${SMOKE_IMAGE} to list its files"
  if ! "$CLI" export "$lcid" | tar -t >"$listing"; then
    "$CLI" rm -f "$lcid" >/dev/null 2>&1 || true
    rm -f "$listing"
    fail "could not list the filesystem of ${SMOKE_IMAGE}"
  fi
  "$CLI" rm -f "$lcid" >/dev/null 2>&1 || true
  [ -s "$listing" ] || { rm -f "$listing"; fail "image filesystem listing is empty"; }
  found="$(grep -E '(^|/)workspace/app/.*\.next/static/.*\.map$|node_modules/@sentry/(cli|bundler-plugins)(/|$)' "$listing" | head -n 20 || true)"
  rm -f "$listing"
  [ -z "$found" ] || fail "the image carries source maps or build-only Sentry tooling: ${found}"
  echo "✅ smoke: image has no SENTRY_AUTH_TOKEN, no source maps, no @sentry/cli or bundler-plugins"
fi

start_server
wait_for_server

# The extension id proves the runtime-env script serves the container's values;
# the key proves ClerkProvider (and, by 200, the proxy) used the runtime key.
grep -q "\"ENX_EXTENSION_ID\":\"${EXT_ID}\"" "$BODY" \
  || fail "HTML does not carry the runtime ENX_EXTENSION_ID (build-time value served?)"
grep -q "$PK" "$BODY" \
  || fail "HTML does not carry the runtime CLERK_PUBLISHABLE_KEY"

if [ -z "$CID" ] && grep -q "Missing publishableKey" "$LOG"; then
  fail "server logged 'Missing publishableKey' even though / answered"
fi

echo "✅ smoke: GET / -> 200, runtime key and extension id served"

check_theme_policy() {
  local expected="$1" headers
  headers="$(curl -fsS -D - -o "$BODY" -m 30 "${URL}theme-policy")" \
    || fail "GET /theme-policy failed"
  grep -Eq '^HTTP/[^ ]+ 200 ' <<< "$headers" || fail "theme policy did not return 200"
  grep -Eiq '^cache-control: no-store[[:space:]]*$' <<< "$headers" || fail "theme policy is cacheable"
  [ "$(cat "$BODY")" = "{\"themeSwitchEnabled\":${expected}}" ] \
    || fail "unexpected theme policy (want ${expected})"
  echo "✅ smoke: public theme policy returns ${expected} with no-store"
}

check_theme_policy false

# ADR-105: every localised public page renders per request, so each of the 14
# URLs (English and Chinese landing, pricing, legal and data-source pages)
# must serve the same runtime values from the one image, with absolute,
# reciprocal canonical and hreflang URLs on the runtime site origin.
# Next.js emits the site root without a trailing slash; accept both forms of
# the root and keep exact matches for every other path.
url_re() {
  if [ "$1" = "/" ]; then printf '%s/?' "$SITE_URL"; else printf '%s%s' "$SITE_URL" "$1"; fi
}
# An empty lang_zh means English only (UI_LANGUAGES=en): the page must then
# publish no Chinese alternate and link no Chinese URL.
check_localised() {
  local path="$1" lang_en="$2" lang_zh="$3" code
  code="$(curl -s -o "$BODY" -w '%{http_code}' -m 30 "http://127.0.0.1:${PORT}${path}" || true)"
  [ "$code" = "200" ] || fail "GET ${path} returned HTTP ${code} (want 200)"
  grep -q "\"ENX_EXTENSION_ID\":\"${EXT_ID}\"" "$BODY" \
    || fail "${path}: HTML does not carry the runtime ENX_EXTENSION_ID"
  grep -q "$PK" "$BODY" \
    || fail "${path}: HTML does not carry the runtime CLERK_PUBLISHABLE_KEY"
  grep -Eq "<link[^>]*rel=\"canonical\"[^>]*href=\"$(url_re "$path")\"" "$BODY" \
    || fail "${path}: canonical is not ${SITE_URL}${path}"
  grep -Eq "<link[^>]*hrefLang=\"en\"[^>]*href=\"$(url_re "$lang_en")\"" "$BODY" \
    || fail "${path}: hreflang en is not ${SITE_URL}${lang_en}"
  if [ -n "$lang_zh" ]; then
    grep -Eq "<link[^>]*hrefLang=\"zh\"[^>]*href=\"$(url_re "$lang_zh")\"" "$BODY" \
      || fail "${path}: hreflang zh is not ${SITE_URL}${lang_zh}"
  else
    if grep -Eq 'hrefLang="zh"' "$BODY"; then
      fail "${path}: still carries hreflang zh"
    fi
    if grep -Eq "<link[^>]*href=\"[^\"]*/zh[/\"]" "$BODY"; then
      fail "${path}: still links a Chinese URL"
    fi
  fi
}
# The beta page renders its content in <main lang>; check the page language on
# the body fetched by the check_localised call just before.
check_beta_lang() {
  grep -Eq "<main[^>]*lang=\"$2\"" "$BODY" \
    || fail "$1: beta content is not rendered with <main lang=\"$2\">"
}
check_localised / / /zh
check_localised /zh / /zh
for page in pricing privacy terms refund data-sources beta; do
  check_localised "/${page}" "/${page}" "/zh/${page}"
  [ "$page" != beta ] || check_beta_lang "/${page}" en
  check_localised "/zh/${page}" "/${page}" "/zh/${page}"
  [ "$page" != beta ] || check_beta_lang "/zh/${page}" zh
done
echo "✅ smoke: 14 localised URLs -> 200, runtime values, canonical and hreflang on ${SITE_URL}"

if [ -n "${SMOKE_VERSION:-}" ]; then
  grep -q "\"ENX_VERSION\":\"${SMOKE_VERSION}\"" "$BODY" \
    || fail "HTML does not carry the image's ENX_VERSION (${SMOKE_VERSION})"
  echo "✅ smoke: image version ${SMOKE_VERSION} served"
fi

code="$(curl -s -o "$BODY" -w '%{http_code}' -m 30 "http://127.0.0.1:${PORT}/sitemap.xml" || true)"
[ "$code" = "200" ] || fail "GET /sitemap.xml returned HTTP ${code} (want 200)"
for want in "<loc>${SITE_URL}/pricing</loc>" "<loc>${SITE_URL}/zh/pricing</loc>" \
  "hreflang=\"en\"" "hreflang=\"zh\""; do
  grep -q "$want" "$BODY" || fail "sitemap.xml lacks ${want}"
done
echo "✅ smoke: sitemap lists English and Chinese URLs with en and zh alternates"

# The API relay must follow the container's API_BASE_URL, not a value frozen at
# build time (next.config rewrites() froze it once: production would have
# relayed to the homelab API). The host is unresolvable, so the request fails;
# what matters is which host the server tried.
curl -s -o /dev/null -m 15 "http://127.0.0.1:${PORT}/api/smoke-relay-check" || true
server_log() { if [ -n "$CID" ]; then "$CLI" logs "$CID" 2>&1; else cat "$LOG"; fi; }
# Capture the log before matching: `server_log | grep -q` lets grep exit on the
# first match, the log writer then dies of SIGPIPE, and pipefail turns a found
# match into a failure.
relayed() { local log; log="$(server_log)"; [[ "$log" == *api.smoke.invalid* ]]; }
for _ in 1 2 3 4 5 6 7 8 9 10; do
  relayed && break
  sleep 1
done
relayed \
  || fail "/api/* was not relayed to the runtime API_BASE_URL (${API_BASE_URL}); target is frozen at build time"

echo "✅ smoke: /api/* relayed to the runtime API_BASE_URL"

# ADR-108: the same artifact with UI_LANGUAGES=en offers English only. Stop the
# unset run first: the port is free.
stop_server
start_server UI_LANGUAGES=en
wait_for_server

# Each localised Chinese URL goes to its English counterpart with a 307 and the
# query string intact.
QUERY='?plan=pro&ref=smoke'
for pair in "/zh:/" "/zh/pricing:/pricing" "/zh/privacy:/privacy" \
  "/zh/terms:/terms" "/zh/refund:/refund" "/zh/data-sources:/data-sources"; do
  from="${pair%%:*}"
  to="${pair#*:}"
  redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 30 "http://127.0.0.1:${PORT}${from}${QUERY}" || true)"
  got="${redirect%% *}"
  [ "$got" = "307" ] || fail "UI_LANGUAGES=en: GET ${from}${QUERY} returned HTTP ${got} (want 307)"
  # The host the server sees is the harness's business; the path and query are the app's.
  loc="${redirect#* }"
  [[ "$loc" =~ ^https?://[^/]+(.*)$ ]] && loc="${BASH_REMATCH[1]}"
  [ "$loc" = "${to}${QUERY}" ] \
    || fail "UI_LANGUAGES=en: ${from}${QUERY} redirects to '${loc}' (want ${to}${QUERY})"
done
echo "✅ smoke: UI_LANGUAGES=en redirects the six Chinese URLs with 307, query kept"

# The English pages publish an English canonical and hreflang, and no zh.
for path in / /pricing /privacy /terms /refund /data-sources /beta; do
  check_localised "$path" "$path" ""
done
echo "✅ smoke: UI_LANGUAGES=en serves English canonical and hreflang without zh"

# /welcome with a Chinese choice cookie is English, whatever the cookie says.
code="$(curl -s -o "$BODY" -w '%{http_code}' -m 30 \
  -H 'Cookie: catglish_ui_language=zh' "http://127.0.0.1:${PORT}/welcome" || true)"
[ "$code" = "200" ] || fail "UI_LANGUAGES=en: GET /welcome returned HTTP ${code} (want 200)"
grep -q '<html lang="en"' "$BODY" \
  || fail "UI_LANGUAGES=en: /welcome with the zh cookie is not <html lang=\"en\">"
grep -q 'Welcome to Catglish' "$BODY" \
  || fail "UI_LANGUAGES=en: /welcome with the zh cookie lacks the English heading 'Welcome to Catglish'"
if grep -q '欢迎使用' "$BODY"; then
  fail "UI_LANGUAGES=en: /welcome with the zh cookie rendered Chinese copy"
fi
grep -q '"ENX_UI_LANGUAGES":"en"' "$BODY" \
  || fail "UI_LANGUAGES=en: /welcome HTML does not carry ENX_UI_LANGUAGES=en"
echo "✅ smoke: UI_LANGUAGES=en serves /welcome in English despite the zh cookie"

code="$(curl -s -o "$BODY" -w '%{http_code}' -m 30 "http://127.0.0.1:${PORT}/sitemap.xml" || true)"
[ "$code" = "200" ] || fail "UI_LANGUAGES=en: GET /sitemap.xml returned HTTP ${code} (want 200)"
grep -Eq "<loc>${SITE_URL}/pricing</loc>" "$BODY" \
  || fail "UI_LANGUAGES=en: sitemap.xml does not list ${SITE_URL}/pricing"
grep -Eq "hreflang=\"en\"[^>]*href=\"${SITE_URL}/pricing\"" "$BODY" \
  || fail "UI_LANGUAGES=en: sitemap.xml has no en alternate for ${SITE_URL}/pricing"
if grep -q '/zh' "$BODY"; then
  fail "UI_LANGUAGES=en: sitemap.xml lists a Chinese URL"
fi
if grep -q 'hreflang="zh"' "$BODY"; then
  fail "UI_LANGUAGES=en: sitemap.xml carries a zh alternate"
fi
echo "✅ smoke: UI_LANGUAGES=en sitemap lists English URLs with en alternates and no Chinese URL"

stop_server

# ADR-106 Decision 4: the default UI language is a runtime setting, so the SAME
# artifact started with UI_DEFAULT_LANGUAGE=zh serves Chinese unprefixed and
# English under /en, with self-canonical and reciprocal hreflang URLs.
start_server UI_DEFAULT_LANGUAGE=zh
wait_for_server

# The unprefixed pages are Chinese, the /en pages English.
grep -Eq '<html[^>]*lang="zh"' "$BODY" || fail "zh default: / is not rendered with <html lang=\"zh\">"
check_localised / /en /
check_localised /en /en /
for page in pricing privacy terms refund data-sources beta; do
  check_localised "/${page}" "/en/${page}" "/${page}"
  [ "$page" != beta ] || check_beta_lang "/${page}" zh
  check_localised "/en/${page}" "/en/${page}" "/${page}"
  [ "$page" != beta ] || check_beta_lang "/en/${page}" en
done
code="$(curl -s -o "$BODY" -w '%{http_code}' -m 30 "http://127.0.0.1:${PORT}/en/pricing" || true)"
grep -Eq '<html[^>]*lang="en"' "$BODY" || fail "zh default: /en/pricing is not rendered with <html lang=\"en\">"

# The default's own prefix redirects to the unprefixed URL, query kept.
redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 30 "http://127.0.0.1:${PORT}/zh/pricing?ref=smoke" || true)"
[[ "$redirect" =~ ^30[78]\ https?://[^/]+/pricing\?ref=smoke$ ]] \
  || fail "zh default: /zh/pricing?ref=smoke redirected to '${redirect}' (want /pricing?ref=smoke)"
redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 30 "http://127.0.0.1:${PORT}/zh" || true)"
[[ "$redirect" =~ ^30[78]\ https?://[^/]+/$ ]] \
  || fail "zh default: /zh redirected to '${redirect}' (want /)"
echo "✅ smoke: UI_DEFAULT_LANGUAGE=zh serves Chinese unprefixed, English under /en, and /zh redirects"

stop_server

# The same build must serve all runtime policy values without a session.
for setting in false true yes; do
  start_server "ENX_THEME_SWITCH_ENABLED=${setting}"
  wait_for_server
  expected=false
  [ "$setting" != true ] || expected=true
  check_theme_policy "$expected"
  stop_server
done

# ADR-036, ADR-108: an unsupported AUTH_PROVIDER, UI_LANGUAGES or
# UI_DEFAULT_LANGUAGE must stop the same artifact at start-up, with a
# diagnostic naming the variable, before any HTTP request.
BAD_LOG="$(mktemp)"
trap 'rm -f "$BAD_LOG"; cleanup' EXIT
# expect_start_failure LABEL NEEDLE VAR=value...: the same artifact must exit
# nonzero at start-up with a diagnostic containing NEEDLE (ADR-036, #1424).
expect_start_failure() {
  local label="$1" needle="$2"
  shift 2
  local BAD_PID="" BAD_CID="" arg
  if [ -n "${SMOKE_IMAGE:-}" ]; then
    local envs=()
    for arg in "$@"; do envs+=(-e "$arg"); done
    BAD_CID="$("$CLI" run -d "${envs[@]}" \
      -e CLERK_PUBLISHABLE_KEY="$PK" -e CLERK_SECRET_KEY="$SK" \
      -e API_BASE_URL="$API_BASE_URL" -e SITE_URL="$SITE_URL" \
      "$SMOKE_IMAGE")"
    bad_alive() { [ "$("$CLI" inspect -f '{{.State.Running}}' "$BAD_CID")" = "true" ]; }
    bad_code() { "$CLI" inspect -f '{{.State.ExitCode}}' "$BAD_CID"; }
    bad_logs() { "$CLI" logs "$BAD_CID" 2>&1; }
  else
    (cd .next/standalone && exec env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
      NODE_ENV=production PORT="$PORT" "$@" \
      CLERK_PUBLISHABLE_KEY="$PK" CLERK_SECRET_KEY="$SK" \
      API_BASE_URL="$API_BASE_URL" SITE_URL="$SITE_URL" \
      node "$LAUNCHER") >"$BAD_LOG" 2>&1 &
    BAD_PID=$!
    bad_alive() { kill -0 "$BAD_PID" 2>/dev/null; }
    bad_code() { wait "$BAD_PID" 2>/dev/null && echo 0 || echo $?; }
    bad_logs() { cat "$BAD_LOG"; }
  fi

  local bad_deadline=$((SECONDS + TIMEOUT))
  while bad_alive && [ "$SECONDS" -lt "$bad_deadline" ]; do
    sleep 1
  done
  if bad_alive; then
    [ -n "$BAD_PID" ] && kill "$BAD_PID" 2>/dev/null || true
    [ -n "$BAD_CID" ] && "$CLI" rm -f "$BAD_CID" >/dev/null 2>&1 || true
    echo "❌ smoke: ${label} still running after ${TIMEOUT}s (want a start-up failure)" >&2
    exit 1
  fi
  local bad_exit bad_out
  bad_exit="$(bad_code)"
  bad_out="$(bad_logs)"
  [ -n "$BAD_CID" ] && "$CLI" rm -f "$BAD_CID" >/dev/null 2>&1 || true
  if [ "$bad_exit" = "0" ]; then
    echo "❌ smoke: ${label} exited 0 (want nonzero)" >&2
    echo "$bad_out" >&2
    exit 1
  fi
  if [[ "$bad_out" != *"$needle"* ]]; then
    echo "❌ smoke: ${label} exited ${bad_exit} without a diagnostic naming ${needle}" >&2
    echo "$bad_out" >&2
    exit 1
  fi
  echo "✅ smoke: ${label} exits ${bad_exit} at start-up with a diagnostic"
}

expect_start_failure "AUTH_PROVIDER=unknown" AUTH_PROVIDER AUTH_PROVIDER=unknown
expect_start_failure "Logto without configuration" LOGTO_BASE_URL AUTH_PROVIDER=logto
LOGTO_ENV=(LOGTO_ENDPOINT=https://auth.smoke.invalid LOGTO_APP_ID=smoke-app
  LOGTO_APP_SECRET=smoke-app-placeholder LOGTO_COOKIE_SECRET=smoke-cookie-placeholder-32-characters
  LOGTO_API_RESOURCE=https://api.smoke.invalid LOGTO_BASE_URL=https://smoke.invalid)
expect_start_failure "Logto invalid resource" LOGTO_API_RESOURCE AUTH_PROVIDER=logto "${LOGTO_ENV[@]}" LOGTO_API_RESOURCE=invalid
expect_start_failure "invalid WeChat opt-in" LOGTO_WECHAT_ENABLED LOGTO_WECHAT_ENABLED=True
expect_start_failure "enabled China Logto without WeChat IdP name" LOGTO_WECHAT_IDP_NAME \
  EDITION=cn AUTH_PROVIDER=logto "${LOGTO_ENV[@]}" LOGTO_WECHAT_ENABLED=true
# #1424: the China edition's AUTH_PROVIDER=none is refused outside EDITION=cn,
# and an unknown EDITION never falls back to global.
expect_start_failure "AUTH_PROVIDER=none without EDITION=cn" AUTH_PROVIDER AUTH_PROVIDER=none
expect_start_failure "AUTH_PROVIDER=none with EDITION=global" AUTH_PROVIDER EDITION=global AUTH_PROVIDER=none
expect_start_failure "EDITION=bogus" EDITION EDITION=bogus
expect_start_failure "UI_LANGUAGES=" UI_LANGUAGES UI_LANGUAGES=
expect_start_failure "UI_LANGUAGES=en,,zh" UI_LANGUAGES UI_LANGUAGES=en,,zh
expect_start_failure "UI_LANGUAGES=fr" UI_LANGUAGES UI_LANGUAGES=fr
expect_start_failure "UI_LANGUAGES=zh" UI_LANGUAGES UI_LANGUAGES=zh
expect_start_failure "UI_LANGUAGES=zh on the China edition with Clerk" UI_LANGUAGES EDITION=cn AUTH_PROVIDER=clerk UI_LANGUAGES=zh
expect_start_failure "UI_LANGUAGES=en UI_DEFAULT_LANGUAGE=zh" UI_DEFAULT_LANGUAGE UI_LANGUAGES=en UI_DEFAULT_LANGUAGE=zh
expect_start_failure "UI_LANGUAGES=en,zh UI_DEFAULT_LANGUAGE=fr" UI_DEFAULT_LANGUAGE UI_LANGUAGES=en,zh UI_DEFAULT_LANGUAGE=fr
expect_start_failure "UI_LANGUAGES=en,zh UI_DEFAULT_LANGUAGE=" UI_DEFAULT_LANGUAGE UI_LANGUAGES=en,zh UI_DEFAULT_LANGUAGE=

# #1424: EDITION=cn AUTH_PROVIDER=none starts with no Clerk credentials and
# serves the Chinese-only review site and its operator footer record.
CN_URL="http://127.0.0.1:${PORT}/"
if [ -n "${SMOKE_IMAGE:-}" ]; then
  CID="$("$CLI" run -d -p "127.0.0.1:${PORT}:3000" \
    -e EDITION=cn -e AUTH_PROVIDER=none -e UI_LANGUAGES=zh \
    -e SITE_URL="$SITE_URL" "$SMOKE_IMAGE")"
else
  (cd .next/standalone && exec env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
    NODE_ENV=production PORT="$PORT" \
    EDITION=cn AUTH_PROVIDER=none UI_LANGUAGES=zh SITE_URL="$SITE_URL" \
    node "$LAUNCHER") >"$LOG" 2>&1 &
  PID=$!
fi
code="000"
deadline=$((SECONDS + TIMEOUT))
while [ "$SECONDS" -lt "$deadline" ]; do
  if [ -n "$PID" ] && ! kill -0 "$PID" 2>/dev/null; then
    fail "EDITION=cn AUTH_PROVIDER=none server exited before answering"
  fi
  code="$(curl -s -o "$BODY" -w '%{http_code}' -m 10 "$CN_URL" || true)"
  [ "$code" = "200" ] && break
  sleep 1
done
[ "$code" = "200" ] || fail "EDITION=cn GET / returned HTTP ${code} (want 200)"
grep -q "辽ICP备2026029069号-1" "$BODY" || fail "EDITION=cn home lacks the ICP record"
grep -q "星钺（大连）科技有限公司" "$BODY" || fail "EDITION=cn home lacks the operator name"
redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 10 "${CN_URL}sign-in")"
[[ "$redirect" == 30*" ${CN_URL}" ]] || fail "EDITION=cn /sign-in -> '${redirect}' (want a redirect to ${CN_URL})"

echo "✅ smoke: EDITION=cn AUTH_PROVIDER=none starts without Clerk credentials, serves the ICP footer and redirects /sign-in"

grep -q '"ENX_UI_LANGUAGES":"zh"' "$BODY" || fail "China review site did not offer only Chinese"
grep -q '<html lang="zh"' "$BODY" || fail "China review site did not render Chinese"
redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 10 "${CN_URL}en/pricing?ref=smoke")"
[[ "$redirect" == "307 ${CN_URL}pricing?ref=smoke" ]] \
  || fail "Chinese-only review site did not redirect the English pricing URL"
echo "✅ smoke: UI_LANGUAGES=zh renders only Chinese on the review site and redirects English pricing"

# Run discovery on loopback alongside the web server, including inside the
# container in image mode. The SDK generates the redirect from this metadata.
discovery_port=$((PORT + 1))
image_node=(node)
if [ -n "${SMOKE_IMAGE:-}" ]; then
  discovery_port=3001
  if [ -n "$("$CLI" image inspect -f '{{index .Config.Labels "io.buildpacks.lifecycle.metadata"}}' "$SMOKE_IMAGE")" ]; then
    # Direct (`--`): the launcher puts the runtime Node layer on PATH and
    # execs node. Without `--` it runs the command through bash, which this
    # run image does not have (ADR-055).
    image_node=(/cnb/lifecycle/launcher -- node)
  fi
fi
discovery_origin="http://127.0.0.1:${discovery_port}"
discovery_fixture='
  const http = require("node:http");
  const origin = new URL(process.argv[1]);
  http.createServer((request, response) => {
    if (request.url !== "/oidc/.well-known/openid-configuration") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ authorization_endpoint: new URL("/oidc/auth", origin) }));
  }).listen(origin.port, origin.hostname, () => console.log("ready"));
'

for enabled in false true; do
  stop_server
  idp_name=""
  if [ "$enabled" = true ]; then idp_name=smoke-wechat-web; fi
  settings=("${LOGTO_ENV[@]}" LOGTO_ENDPOINT="$discovery_origin" LOGTO_BASE_URL="${URL%/}"
    LOGTO_WECHAT_ENABLED="$enabled" LOGTO_WECHAT_IDP_NAME="$idp_name")
  if [ -n "${SMOKE_IMAGE:-}" ]; then
    logto_env=()
    for kv in "${settings[@]}"; do logto_env+=(-e "$kv"); done
    CID="$("$CLI" run -d -p "127.0.0.1:${PORT}:3000" \
      -e EDITION=cn -e AUTH_PROVIDER=logto -e SITE_URL="$SITE_URL" \
      "${logto_env[@]}" "$SMOKE_IMAGE")"
    "$CLI" exec "$CID" "${image_node[@]}" -e "$discovery_fixture" "$discovery_origin" >"$DISCOVERY_LOG" 2>&1 &
  else
    (cd .next/standalone && exec env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
      NODE_ENV=production PORT="$PORT" EDITION=cn AUTH_PROVIDER=logto SITE_URL="$SITE_URL" \
      "${settings[@]}" node "$LAUNCHER") >"$LOG" 2>&1 &
    PID=$!
    node -e "$discovery_fixture" "$discovery_origin" >"$DISCOVERY_LOG" 2>&1 &
  fi
  DISCOVERY_PID=$!
  wait_for_server
  deadline=$((SECONDS + TIMEOUT))
  until grep -qx ready "$DISCOVERY_LOG"; do
    if ! kill -0 "$DISCOVERY_PID" 2>/dev/null || [ "$SECONDS" -ge "$deadline" ]; then
      cat "$DISCOVERY_LOG" >&2
      fail "Logto discovery fixture did not start"
    fi
    sleep 1
  done
  session="$(curl -fsS -m 10 "${URL}auth/logto/session")"
  [[ "$session" == '{"subject":null}' ]] || fail "Logto signed-out session: $session"
  if grep -Eq 'smoke-app-placeholder|smoke-cookie-placeholder|LOGTO_WECHAT_|smoke-wechat-web' "$BODY"; then
    fail "Logto server settings were included in page HTML"
  fi
  node --input-type=module - "$URL" "$discovery_origin" "$idp_name" <<'NODE' || fail "Logto initiation redirects (flag $enabled)"
import assert from 'node:assert/strict'

const [baseUrl, discoveryOrigin, idpName] = process.argv.slice(2)
const redirectFrom = async (requestUrl) => {
  const response = await fetch(requestUrl, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
  const location = response.headers.get('location')
  assert.ok(response.status >= 300 && response.status < 400 && location,
    `${requestUrl} returned HTTP ${response.status}, expected a redirect`)
  return new URL(location, requestUrl)
}

for (const [action, mode] of [['sign-in', 'signIn'], ['sign-up', 'signUp']]) {
  const direct = new URL(`/auth/logto/${action}`, baseUrl)
  const fromPublic = await redirectFrom(new URL(action, baseUrl))
  assert.equal(fromPublic.origin + fromPublic.pathname, direct.href)
  for (const entry of [fromPublic, direct]) {
    const authorization = await redirectFrom(entry)
    assert.equal(authorization.origin + authorization.pathname, `${discoveryOrigin}/oidc/auth`)
    assert.equal(authorization.searchParams.get('redirect_uri'), new URL('/auth/logto/callback', baseUrl).href)
    assert.equal(authorization.searchParams.get('interaction_mode'), mode)
    assert.deepEqual(authorization.searchParams.getAll('direct_sign_in'), idpName ? [`social:${idpName}`] : [])
  }
}
NODE
  echo "✅ smoke: Logto public and direct sign-in/sign-up redirects (WeChat flag $enabled)"
  kill "$DISCOVERY_PID" 2>/dev/null || true
  wait "$DISCOVERY_PID" 2>/dev/null || true
  DISCOVERY_PID=""
done
