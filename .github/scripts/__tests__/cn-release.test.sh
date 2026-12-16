#!/usr/bin/env bash
# Tests for the China-edition release steps (.github/scripts/cn-release/*.sh,
# run by .github/workflows/deploy-prod-cn.yml): `bash .github/scripts/__tests__/cn-release.test.sh`.
# External commands (aws, skopeo, ossutil, ssh, sleep) are stubs on PATH that
# log their argv, so the real scripts run end to end with no network.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
scripts="$root/.github/scripts/cn-release"
workflow="$root/.github/workflows/deploy-prod-cn.yml"
prod="$root/.github/workflows/deploy-prod.yml"

failures=0
before=0
name=""
tmp=""
trap '[ -z "$tmp" ] || rm -rf "$tmp"' EXIT

# shellcheck source=assert.sh
. "$here/assert.sh"
# clean reports ok only when this test (since its fresh) recorded no failure.
clean() { if [ "$failures" = "$before" ]; then pass; fi; }

# fresh makes a sandbox with stub commands in $tmp/bin and an empty call log.
fresh() {
  before=$failures
  [ -z "$tmp" ] || rm -rf "$tmp"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/cn-release-test.XXXXXX")
  mkdir -p "$tmp/bin" "$tmp/work"
  : >"$tmp/calls"
  for cmd in sleep skopeo ssh ossutil timeout curl unzip; do
    cat >"$tmp/bin/$cmd" <<STUB
#!/usr/bin/env bash
printf '%s %s\n' "$cmd" "\$*" >>"$tmp/calls"
if [ -x "$tmp/behave-$cmd" ]; then exec "$tmp/behave-$cmd" "\$@"; fi
STUB
    chmod +x "$tmp/bin/$cmd"
  done
  # An image build must never run: these log the call and fail.
  for cmd in docker podman buildah; do
    cat >"$tmp/bin/$cmd" <<STUB
#!/usr/bin/env bash
printf '%s %s\n' "$cmd" "\$*" >>"$tmp/calls"
exit 1
STUB
    chmod +x "$tmp/bin/$cmd"
  done
  # date reads the fake clock when a test starts one (see fake_clock).
  cat >"$tmp/bin/date" <<STUB
#!/usr/bin/env bash
if [ -f "$tmp/clock" ]; then cat "$tmp/clock"; else PATH=/usr/bin:/bin exec date "\$@"; fi
STUB
  chmod +x "$tmp/bin/date"
  # timeout runs the command after dropping its options and duration argument.
  cat >"$tmp/behave-timeout" <<'STUB'
#!/usr/bin/env bash
while [ "${1#--}" != "$1" ]; do shift; done
shift
exec "$@"
STUB
  chmod +x "$tmp/behave-timeout"
  export PATH="$tmp/bin:$PATH"
}

behave() { # behave <cmd> <script body>
  printf '#!/usr/bin/env bash\n%s\n' "$2" >"$tmp/behave-$1"
  chmod +x "$tmp/behave-$1"
}

# fake_clock starts a fake clock; each stubbed sleep advances it by its argument.
fake_clock() {
  echo 1000 >"$tmp/clock"
  behave sleep 'echo $(( $(cat "'"$tmp"'/clock") + $1 )) >"'"$tmp"'/clock"'
}

# skopeo_writes <bytes-expr> [pre-command]: a skopeo stub that printf's <bytes-expr>
# into the archive path of its docker-archive:<path>:<image>:<tag> destination.
skopeo_writes() {
  behave skopeo "${2:-:}"'; dest=${@: -1}; p=${dest#docker-archive:}; p=${p%%:*}; printf "%s" '"$1"' >"$p"'
}

calls() { cat "$tmp/calls"; }
count() { grep -c -- "$1" "$tmp/calls" || true; }

# ---- operator dispatch -----------------------------------------------------
name="release dispatch selects only the requested deployment and validates tags"; fresh
for edition in global cn; do
  case "$edition" in
    global) workflow_file=deploy-prod.yml ;;
    cn) workflow_file=deploy-prod-cn.yml ;;
  esac
  cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >> "$GH_CALLS"
STUB
  chmod +x "$tmp/bin/gh"
  export GH_CALLS="$tmp/gh"
  : >"$GH_CALLS"
  bash "$root/.github/scripts/dispatch-production-release.sh" "$edition" v0.2.0 || fail "$edition failed to dispatch"
  expected=$(printf '%s\n' workflow run "$workflow_file" --repo wiloon/enx --ref main --raw-field tag=v0.2.0)
  [ "$(cat "$GH_CALLS")" = "$expected" ] || fail "$edition dispatched the wrong workflow or arguments"
  : >"$GH_CALLS"
  if bash "$root/.github/scripts/dispatch-production-release.sh" "$edition" latest >/dev/null 2>&1; then fail "$edition accepted an invalid tag"; fi
  [ ! -s "$GH_CALLS" ] || fail "$edition dispatched an invalid tag"
done
unset GH_CALLS
clean

# ---- validate-tag ----------------------------------------------------------
for tag in v0.2.0 v0.2.0-rc.1; do
  name="validate-tag accepts $tag"; fresh
  if bash "$scripts/validate-tag.sh" "$tag" >/dev/null 2>&1; then pass; else fail "rejected"; fi
done
for tag in v0.2 'v1.0.0; rm -rf /' 'v1.0.0
x' '' latest; do
  name="validate-tag rejects '${tag//$'\n'/\\n}'"; fresh
  out=$(bash "$scripts/validate-tag.sh" "$tag" 2>&1) && fail "accepted" || {
    case "$out" in *"not a valid release tag"*) pass ;; *) fail "no clear message: $out" ;; esac
  }
done

# ---- wait-ecr --------------------------------------------------------------
# aws stub: runs <body> with $n = the number of aws calls so far.
aws_stub() { # aws_stub <body>
  cat >"$tmp/bin/aws" <<STUB
#!/usr/bin/env bash
printf 'aws %s\n' "\$*" >>"$tmp/calls"
n=\$(grep -c '^aws ' "$tmp/calls")
$1
STUB
  chmod +x "$tmp/bin/aws"
}
export CN_COMPONENT=enx-ui

name="wait-ecr: missing tag then manifest prints the digest once"; fresh
fake_clock
aws_stub 'if [ "$n" -lt 2 ]; then echo "An error occurred (ImageNotFoundException) when calling the DescribeImages operation" >&2; exit 254; fi; echo sha256:abc123'
out=$(CN_ECR_WAIT_SECONDS=600 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 2>/dev/null)
[ "$out" = "sha256:abc123" ] || fail "digest output: $out"
[ "$(count '^aws ')" = 2 ] || fail "expected 2 aws calls"
[ "$(count '^sleep 5')" = 1 ] || fail "expected one 5s poll"
calls | grep -q 'imageTag=v0.2.0' || fail "exact tag not queried"
clean

name="wait-ecr: tag that stays absent fails at the deadline"; fresh
fake_clock
aws_stub 'echo "An error occurred (ImageNotFoundException)" >&2; exit 254'
if CN_ECR_WAIT_SECONDS=20 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 >"$tmp/out" 2>"$tmp/err"; then fail "succeeded"
elif grep -q 'did not appear' "$tmp/err" && [ "$(count '^sleep')" -ge 3 ] && [ "$(count '^sleep')" -le 5 ]; then pass
else fail "no timeout message or wrong poll count: $(cat "$tmp/err") / $(count '^sleep')"; fi

name="wait-ecr: registry error other than missing image fails at once"; fresh
aws_stub 'echo "An error occurred (AccessDeniedException)" >&2; exit 254'
if CN_ECR_WAIT_SECONDS=600 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 >/dev/null 2>"$tmp/err"; then fail "succeeded"
elif [ "$(count '^sleep')" = 0 ] && grep -q 'AccessDenied' "$tmp/err"; then pass
else fail "polled or hid the error: $(cat "$tmp/err")"; fi

# The deadline is elapsed time: a slow AWS call counts against it.
name="wait-ecr: a digest returned after the deadline is refused"; fresh
fake_clock
aws_stub 'echo $(( $(cat "'"$tmp"'/clock") + 30 )) >"'"$tmp"'/clock"; echo sha256:late'
if CN_ECR_WAIT_SECONDS=20 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 >"$tmp/out" 2>"$tmp/err"; then fail "succeeded"
elif [ -s "$tmp/out" ]; then fail "printed a digest: $(cat "$tmp/out")"
elif ! grep -q 'did not appear' "$tmp/err"; then fail "no deadline message: $(cat "$tmp/err")"; fi
clean

name="wait-ecr: each lookup is bounded by the time left"; fresh
fake_clock
aws_stub 'echo "An error occurred (ImageNotFoundException)" >&2; exit 254'
CN_ECR_WAIT_SECONDS=20 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 >/dev/null 2>&1
grep -q '^timeout --kill-after=5 15 aws ' "$tmp/calls" || fail "first lookup (20s left) not term 15 + 5s grace: $(calls)"
grep -q '^timeout --kill-after=5 10 aws ' "$tmp/calls" || fail "second lookup (15s left) not term 10 + 5s grace: $(calls)"
clean

name="wait-ecr: with one second left no lookup starts (a zero kill grace would disable SIGKILL)"; fresh
fake_clock
aws_stub 'echo "An error occurred (ImageNotFoundException)" >&2; exit 254'
if CN_ECR_WAIT_SECONDS=20 CN_ECR_POLL_SECONDS=19 bash "$scripts/wait-ecr.sh" v0.2.0 >/dev/null 2>"$tmp/err"; then fail "succeeded"
elif ! grep -q 'did not appear' "$tmp/err"; then fail "no deadline message: $(cat "$tmp/err")"; fi
[ "$(count '^aws ')" = 1 ] || fail "a lookup started with 1s left: $(calls)"
if grep -q 'kill-after=0' "$tmp/calls"; then fail "zero kill grace: $(calls)"; fi
clean

name="wait-ecr: with two seconds left both timers are 1s"; fresh
fake_clock
aws_stub 'echo "An error occurred (ImageNotFoundException)" >&2; exit 254'
CN_ECR_WAIT_SECONDS=20 CN_ECR_POLL_SECONDS=18 bash "$scripts/wait-ecr.sh" v0.2.0 >/dev/null 2>&1
grep -q '^timeout --kill-after=1 1 aws ' "$tmp/calls" || fail "2s left not term 1 + 1s grace: $(calls)"
clean

# ---- build-archive ---------------------------------------------------------
name="build-archive: one copy of the digest into enx-ui:<tag>, sha of compressed bytes"; fresh
aws_stub 'echo token123'
skopeo_writes '"image-bytes"'
out=$(cd "$tmp/work" && CN_IMAGE=reg.example/enx-ui CN_ARCHIVE_DIR="$tmp/work" bash "$scripts/build-archive.sh" v0.2.0 sha256:abc123 2>/dev/null)
file="$tmp/work/enx-ui-v0.2.0.tar.zst"
expected=$(sha256sum "$file" | cut -d' ' -f1)
[ -f "$file" ] || fail "archive missing"
[ "$out" = "$expected" ] || fail "printed checksum '$out' != '$expected'"
zstd -dc "$file" 2>/dev/null | grep -q image-bytes || fail "archive is not zstd of the docker-archive"
[ "$(count '^skopeo copy')" = 1 ] || fail "expected one skopeo copy"
calls | grep -q 'docker://reg.example/enx-ui@sha256:abc123' || fail "digest source not used"
calls | grep -q ':enx-ui:v0.2.0' || fail "archive tag not enx-ui:v0.2.0"
clean

# ---- upload-and-deploy -----------------------------------------------------
setup_release() {
  fresh
  printf 'bytes' >"$tmp/work/enx-ui-v0.2.0.tar.zst"
  export CN_ARCHIVE_DIR="$tmp/work" CN_SSH_KEY_FILE="$tmp/key" CN_KNOWN_HOSTS_FILE="$tmp/known_hosts"
  : >"$tmp/key"
}

name="upload: tag-derived key, accelerate endpoint, deadline, no read/HEAD"; setup_release
bash "$scripts/upload-oss.sh" v0.2.0 >/dev/null 2>&1 || fail "upload failed"
line=$(grep '^ossutil' "$tmp/calls")
case "$line" in *"cp "*"enx-ui-v0.2.0.tar.zst oss://xingyue-dalian-enx-releases/enx-ui/enx-ui-v0.2.0.tar.zst"*) ;; *) fail "wrong source/key: $line" ;; esac
case "$line" in *"--endpoint https://oss-accelerate.aliyuncs.com"*) ;; *) fail "endpoint: $line" ;; esac
case "$line" in *"--parallel"*) ;; *) fail "not parallel: $line" ;; esac
case "$line" in *" --force"*) ;; *) fail "no --force (would HEAD the key first): $line" ;; esac
case "$line" in *"--region cn-hangzhou"*) ;; *) fail "region: $line" ;; esac
case "$line" in *" stat "*|*" ls "*) fail "reads before write: $line" ;; esac
grep -q '^timeout --kill-after=15 465 ' "$tmp/calls" || fail "upload deadline (480s budget, 15s kill grace) missing: $(calls)"
[ "$(count '^ossutil')" = 1 ] || fail "expected exactly one ossutil call"
[ "$(count '^timeout')" = 1 ] || fail "expected exactly one timeout call"
clean

name="upload failure is a failure"; setup_release
behave ossutil 'exit 3'
bash "$scripts/upload-oss.sh" v0.2.0 >/dev/null 2>&1 && fail "succeeded"
clean

name="deploy: pinned host key, finite SSH options, tag and sha256"; setup_release
sha=$(sha256sum "$tmp/work/enx-ui-v0.2.0.tar.zst" | cut -d' ' -f1)
behave ssh 'echo remote-output'
out=$(bash "$scripts/deploy-ssh.sh" v0.2.0 2>&1)
line=$(grep '^ssh' "$tmp/calls")
for want in "BatchMode=yes" "StrictHostKeyChecking=yes" "ConnectTimeout=30" "ServerAliveInterval=30" "ServerAliveCountMax=6" \
  "UserKnownHostsFile=$tmp/known_hosts" "enx-deploy@121.43.31.225 deploy v0.2.0 $sha"; do
  case "$line" in *"$want"*) ;; *) fail "missing '$want' in: $line" ;; esac
done
case "$out" in *remote-output*) ;; *) fail "ssh output not printed" ;; esac
grep -q '^121.43.31.225 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINKkoo7x65nyfWqbtW4J3Q9iq8RiPRrvDE7WWb+woEJo$' "$tmp/known_hosts" || fail "host key not pinned"
clean

name="deploy: failed ssh fails the job and shows output"; setup_release
behave ssh 'echo rollback-happened; exit 7'
out=$(bash "$scripts/deploy-ssh.sh" v0.2.0 2>&1) && fail "succeeded"
case "$out" in *rollback-happened*) ;; *) fail "output hidden: $out" ;; esac
clean

name="deploy: ssh gets the checksum build-archive printed for the uploaded bytes"; setup_release
behave ssh 'echo ok'
skopeo_writes '"image-bytes"'
aws_stub 'echo token'
printed=$(CN_IMAGE=reg.example/enx-ui bash "$scripts/build-archive.sh" v0.2.0 sha256:d1 2>/dev/null)
bash "$scripts/upload-oss.sh" v0.2.0 >/dev/null 2>&1 || fail "upload failed"
bash "$scripts/deploy-ssh.sh" v0.2.0 >/dev/null 2>&1 || fail "deploy failed"
grep -q "deploy v0.2.0 $printed\$" "$tmp/calls" || fail "ssh did not get $printed: $(calls)"
clean

name="deploy: missing archive fails before ssh"; setup_release
rm -f "$tmp/work/enx-ui-v0.2.0.tar.zst"
bash "$scripts/deploy-ssh.sh" v0.2.0 >/dev/null 2>&1 && fail "succeeded"
[ "$(count '^ssh')" = 0 ] || fail "ssh ran"
clean

# ---- phase 3 reuse: the same scripts for enx-api ---------------------------
name="enx-api: CN_COMPONENT drives ECR repo, archive name, image tag and OSS key"; setup_release
aws_stub 'if [ "$2" = describe-images ]; then echo sha256:api1; else echo token; fi'
skopeo_writes '"api-bytes"'
behave ssh 'echo ok'
export CN_COMPONENT=enx-api
d=$(CN_ECR_WAIT_SECONDS=10 bash "$scripts/wait-ecr.sh" v0.2.0 2>/dev/null)
[ "$d" = sha256:api1 ] || fail "digest: $d"
calls | grep -q -- '--repository-name enx-api ' || fail "wrong ECR repository"
printed=$(CN_IMAGE=reg.example/enx-api bash "$scripts/build-archive.sh" v0.2.0 "$d" 2>/dev/null)
[ -f "$tmp/work/enx-api-v0.2.0.tar.zst" ] || fail "archive enx-api-v0.2.0.tar.zst missing"
calls | grep -q 'docker://reg.example/enx-api@sha256:api1' || fail "wrong source image"
calls | grep -q ':enx-api:v0.2.0' || fail "archive tag not enx-api:v0.2.0"
bash "$scripts/upload-oss.sh" v0.2.0 >/dev/null 2>&1 || fail "upload failed"
calls | grep '^ossutil' | grep -q 'enx-api-v0.2.0.tar.zst oss://xingyue-dalian-enx-releases/enx-api/enx-api-v0.2.0.tar.zst' || fail "wrong OSS key"
bash "$scripts/deploy-ssh.sh" v0.2.0 >/dev/null 2>&1 || fail "deploy failed"
grep -q "deploy v0.2.0 $printed\$" "$tmp/calls" || fail "ssh did not get $printed"
export CN_COMPONENT=enx-ui
clean

name="production tag push never reaches a production deployment job"; fresh
for file in "$workflow" "$prod"; do
  if grep -Eq '^  push:' "$file"; then fail "$(basename "$file") still starts production deployment on push"; fi
done
clean

# ---- workflow YAML ---------------------------------------------------------
# Structure checks on the real files (PyYAML-free: plain greps on stable lines).
# YAML comment lines are dropped first so a commented-out line cannot satisfy
# (or hide) an assertion.
nocomment() { grep -vE '^[[:space:]]*#' "$1"; }
has() { grep -qE -- "$2" < <(nocomment "$1") || fail "$(basename "$1") lacks: $2"; }
wf() { has "$workflow" "$1"; }
wfp() { has "$prod" "$1"; }

# step_names prints the names of the deploy-cn steps that have a `run:` body, in order.
step_names() {
  nocomment "$workflow" | awk '
    /^      - name: / { cur=substr($0, index($0, "name: ") + 6); next }
    /^      - / { cur=""; next }
    cur != "" && /^        run: / { print cur; cur="" }'
}
# step_run prints the `run:` body of the named step.
step_run() {
  nocomment "$workflow" | awk -v n="$1" '
    /^      - name: / { cur=substr($0, index($0, "name: ") + 6); inrun=0; next }
    /^      - / { cur=""; inrun=0; next }
    cur == n && /^        run: \|$/ { inrun=1; next }
    cur == n && /^        run: / { sub(/^        run: /, ""); print; next }
    inrun { if ($0 ~ /^          / || $0 == "") { sub(/^          /, ""); print } else inrun=0 }'
}
# step_env <step> <tag> prints NAME=value for the step's own env block, binding
# the expressions the way Actions would. An expression it does not know fails.
step_env() {
  local l key val
  while IFS= read -r l; do
    key=${l%%: *}; val=${l#*: }
    case "$val" in
      '${{ inputs.tag }}') val=$2 ;;
      '${{ steps.image.outputs.digest }}') val=$(sed -n 's/^digest=//p' "$tmp/gout") ;;
      '${{ secrets.'*) val=fake-secret ;;
      '${{ env.'*) val=fake-env ;;
      *'${{'*) echo "unbound expression in step '$1': $l" >&2; return 1 ;;
    esac
    printf '%s=%s\n' "$key" "$val"
  done < <(nocomment "$workflow" | awk -v n="$1" '
    /^      - name: / { cur=substr($0, index($0, "name: ") + 6); inenv=0; next }
    /^      - / { cur=""; inenv=0; next }
    cur == n && /^        env:$/ { inenv=1; next }
    inenv && /^          [A-Za-z_]+: / { sub(/^          /, ""); print; next }
    { inenv=0 }')
}
# job_env exports the job-level CN_* env of the workflow.
job_env() {
  local l
  while IFS= read -r l; do export "$l"; done < <(nocomment "$workflow" | sed -n "s/^      \(CN_[A-Z_]*\): '\{0,1\}\([^']*\)'\{0,1\}\$/\1=\2/p")
}

name="workflow: trigger, gate, permissions, concurrency, timeout"; fresh
wf "^  workflow_dispatch:$"
wf "^    if: github.ref == 'refs/heads/main' && vars.CN_DEPLOY_ENABLED == 'true'$"
wf "^    environment: production-cn$"
wf "^      id-token: write$"
wf "^  group: production-cn$"
wf "^  cancel-in-progress: false$"
wf "^    timeout-minutes: 20$"
wf "role-to-assume: acs:ram::1531895061985946:role/enx-releases-uploader"
wf "uses: aliyun/configure-aliyun-credentials-action@1e5248c8d5d93a8781ac344a68e19a43341e79e6"
wf "^[[:space:]]+required: true$"
clean

name="workflow: ECR wait and upload deadlines fit the job timeout"; fresh
wait_s=$(nocomment "$workflow" | sed -n "s/^      CN_ECR_WAIT_SECONDS: '\([0-9]*\)'$/\1/p")
up_s=$(nocomment "$workflow" | sed -n "s/^      CN_UPLOAD_TIMEOUT_SECONDS: '\([0-9]*\)'$/\1/p")
if [ -z "$wait_s" ] || [ -z "$up_s" ]; then fail "deadlines not configured (wait='$wait_s' upload='$up_s')"
elif [ $((wait_s + up_s + 240)) -gt $((20 * 60)) ]; then fail "deadlines $wait_s+$up_s s leave under 4 minutes of the 20-minute job"; fi
grep -q 'CN_ECR_WAIT_SECONDS:-420' "$scripts/wait-ecr.sh" || fail "wait-ecr default deadline is not 420"
grep -q 'CN_UPLOAD_TIMEOUT_SECONDS:-480' "$scripts/upload-oss.sh" || fail "upload default deadline is not 480"
clean

# ossutil runs with Aliyun credentials, so its archive must match a pinned
# sha256 before it is unpacked. Run the workflow's own install step on an
# archive that does not match.
name="workflow: ossutil install refuses a mismatched archive before unpacking"; fresh
export RUNNER_TEMP="$tmp/work"
: >"$tmp/github_path"
behave curl 'while [ $# -gt 0 ]; do if [ "$1" = -o ]; then printf tampered >"$2"; fi; shift; done'
if [ -z "$(step_run 'Install ossutil')" ]; then fail "install step not found"; fi
if GITHUB_PATH="$tmp/github_path" bash -eo pipefail -c "$(step_run 'Install ossutil')" >"$tmp/install.out" 2>&1; then fail "install succeeded on a tampered archive"; fi
[ "$(count '^curl')" = 1 ] || fail "archive was not downloaded: $(calls)"
[ "$(count '^unzip')" = 0 ] || fail "archive was unpacked despite the checksum mismatch"
[ ! -s "$tmp/github_path" ] || fail "ossutil put on PATH: $(cat "$tmp/github_path")"
[ ! -e "$RUNNER_TEMP/bin/ossutil" ] || fail "ossutil binary exposed"
unset RUNNER_TEMP
clean

name="workflows: tags only build and the global deployment is manual on main"; fresh
build="$root/.github/workflows/build-prod.yml"
has "$build" "^  push:$"
has "$build" "^      - 'v\*'$"
has "$build" "^  build-api:$"
has "$build" "^  build-ui:$"
if nocomment "$build" | grep -Eq 'workflow_dispatch|ssm send-command|deploy-ssh|upload-oss|^  deploy:'; then fail "image build can deploy"; fi
wfp "^  workflow_dispatch:$"
wfp "^    if: github.ref == 'refs/heads/main'$"
wfp "^    environment: production-global$"
wfp "^  group: production$"
wfp "^  cancel-in-progress: false$"
wfp "^    needs: deploy$"
if nocomment "$prod" | grep -qE 'deploy-prod-cn|production-cn|docker push|ko build'; then fail "global deployment builds images or refers to China deployment"; fi
clean

# Step order: tag validation precedes every credentials step and script; upload
# and deploy are plain sequential steps (no always()/failure() condition), so a
# failed upload skips SSH.
name="workflow: validation first, steps sequential, retry uses the dispatch tag"; fresh
steps=$(nocomment "$workflow" | grep -E '^ +(- )?uses: |^ +(run: |digest=\$\(|sha=\$\()?.*bash \.github/scripts/cn-release/[a-z-]+\.sh')
order=$(printf '%s\n' "$steps" | grep -oE 'validate-tag|configure-aws-credentials|wait-ecr|build-archive|configure-aliyun|upload-oss|deploy-ssh' | tr '\n' ' ')
[ "$order" = "validate-tag configure-aws-credentials wait-ecr build-archive configure-aliyun upload-oss deploy-ssh " ] || fail "step order: $order"
if nocomment "$workflow" | grep -Eq 'if: .*(always|failure|cancelled)\(\)'; then fail "a step runs after failure"; fi
nocomment "$workflow" | grep -q 'RELEASE_TAG: \${{ inputs.tag }}' || fail "tag not taken from inputs.tag"
if nocomment "$workflow" | grep -q 'github.ref_name'; then fail "workflow uses the branch name as an image tag"; fi
nocomment "$workflow" | grep -q 'ENX_CN_DEPLOY_SSH_KEY' || fail "ssh secret missing"
clean

# ---- retry, run from the workflow's own steps ------------------------------
# attempt runs every `run:` step of the workflow in order, with the step's own
# env bound as Actions would (tag = inputs.tag, digest from the earlier step's
# output), stopping at the first failure like Actions does. Only the package
# installs are skipped (no network). Output goes to $tmp/attempt.
attempt() {
  local tag=$1 s l envs
  : >"$tmp/genv"; : >"$tmp/gout"
  (
    cd "$root" || exit 99
    unset CN_ARCHIVE_DIR
    export RUNNER_TEMP="$tmp/work" GITHUB_ENV="$tmp/genv" GITHUB_OUTPUT="$tmp/gout" GITHUB_PATH="$tmp/gpath"
    job_env
    # ATTEMPT_ENV ("NAME=value ...") overrides the job env, e.g. shorter deadlines.
    for l in ${ATTEMPT_ENV:-}; do export "$l"; done
    while IFS= read -r s; do
      case "$s" in 'Install skopeo and zstd'|'Install ossutil') continue ;; esac
      envs=$(step_env "$s" "$tag") || exit 1
      (
        while IFS= read -r l; do if [ -n "$l" ]; then export "$l"; fi; done <<<"$envs"
        bash -e -c "$(step_run "$s")"
      ) || exit 1
      set -a; . "$tmp/genv"; set +a
    done < <(step_names)
  ) >"$tmp/attempt" 2>&1
}

name="retry: same tag, no build or overseas call beyond ECR, fresh archive checksum reaches ssh"; fresh
tag=v0.2.0
aws_stub 'case "$2" in describe-images) echo sha256:d1 ;; get-login-password) echo token ;; *) exit 9 ;; esac'
# every copy writes different bytes, like a regenerated archive.
skopeo_writes '"image-bytes-$(wc -l <"'"$tmp"'/copies")"' 'echo x >>"'"$tmp"'/copies"'
behave ossutil 'exit 3'
behave ssh 'echo deployed'
[ -n "$(step_names)" ] || fail "no run steps found in the workflow"
if attempt "$tag"; then fail "first attempt succeeded despite a failed upload"; fi
[ "$(count '^ssh')" = 0 ] || fail "ssh ran after a failed upload: $(calls)"
first=$(sed -n 's/^Archive sha256: //p' "$tmp/attempt")
[ -n "$first" ] || fail "first attempt printed no archive checksum: $(cat "$tmp/attempt")"
# Retry: the same dispatch tag, with a successful upload.
behave ossutil 'exit 0'
rm -f "$tmp/work/enx-ui-$tag.tar.zst"
attempt "$tag" || fail "retry failed: $(cat "$tmp/attempt")"
second=$(sed -n 's/^Archive sha256: //p' "$tmp/attempt")
actual=$(sha256sum "$tmp/work/enx-ui-$tag.tar.zst" | cut -d' ' -f1)
[ "$second" = "$actual" ] || fail "retry checksum '$second' is not that of the archive on disk '$actual'"
[ "$first" != "$second" ] || fail "retry did not regenerate the archive bytes"
[ "$(count '^ssh')" = 1 ] || fail "expected exactly one ssh call"
grep -q "deploy $tag $actual\$" "$tmp/calls" || fail "ssh did not get the retry checksum $actual: $(calls)"
[ "$(count '^ossutil')" = 2 ] || fail "expected one upload per attempt"
[ "$(grep '^ossutil' "$tmp/calls" | grep -c "oss://xingyue-dalian-enx-releases/enx-ui/enx-ui-$tag.tar.zst ")" = 2 ] || fail "uploads did not target the same tag-derived key"
[ "$(count '^skopeo copy')" = 2 ] || fail "expected one registry copy per attempt"
[ "$(count '^aws ')" -ge 1 ] || fail "no aws calls recorded"
if grep '^aws ' "$tmp/calls" | grep -qvE '^aws ecr (describe-images|get-login-password)'; then fail "overseas call other than ECR lookup/login"; fi
if grep -qE '^(docker|podman|buildah) ' "$tmp/calls"; then fail "an image build ran: $(grep -E '^(docker|podman|buildah) ' "$tmp/calls")"; fi
clean

# ---- stalled commands, run from the workflow's own steps -------------------
# real_timeout swaps the timeout stub for the real one, so a command that
# ignores SIGTERM is really killed.
real_timeout() {
  rm -f "$tmp/behave-timeout" "$tmp/bin/timeout"
  ln -s "$(command -v -p timeout)" "$tmp/bin/timeout"
}

# The budget is 5s with a 3s grace: SIGTERM at 2s, SIGKILL at 5s. Grace added
# after the budget would end at 8s, past the 6s allowed here (1s slack for the
# whole-second SECONDS counter).
name="workflow: an ECR lookup that ignores SIGTERM times out inside its budget; no upload, no ssh"; fresh
real_timeout
aws_stub 'case "$2" in describe-images) trap "" TERM; PATH=/usr/bin:/bin exec sleep 30 ;; *) exit 9 ;; esac'
behave ssh 'echo deployed'
SECONDS=0
ATTEMPT_ENV="CN_ECR_WAIT_SECONDS=5 CN_ECR_KILL_GRACE_SECONDS=3" attempt v0.2.0 && fail "attempt succeeded despite a stalled ECR lookup"
[ "$SECONDS" -le 6 ] || fail "ECR lookup outlived its 5s budget: ${SECONDS}s"
grep -q 'ECR lookup timed out' "$tmp/attempt" || fail "no explicit timeout error: $(cat "$tmp/attempt")"
[ "$(count '^ossutil')" = 0 ] || fail "upload ran after an ECR timeout"
[ "$(count '^ssh')" = 0 ] || fail "ssh ran after an ECR timeout"
clean

# timeout exits 124 when SIGTERM ended the lookup in time.
name="workflow: a lookup ended by SIGTERM (exit 124) fails with a timeout error; no oss, no ssh"; fresh
aws_stub 'echo sha256:d1'
behave timeout 'exit 124'
behave ossutil 'exit 0'
behave ssh 'echo deployed'
ATTEMPT_ENV="CN_ECR_WAIT_SECONDS=600" attempt v0.2.0 && fail "attempt succeeded despite exit 124"
grep -q 'ECR lookup timed out' "$tmp/attempt" || fail "no timeout error: $(cat "$tmp/attempt")"
[ "$(count '^ossutil')" = 0 ] || fail "upload ran after an ECR timeout"
[ "$(count '^ssh')" = 0 ] || fail "ssh ran after an ECR timeout"
clean

name="workflow: an ossutil that ignores SIGTERM is killed inside its budget; ssh never runs"; fresh
real_timeout
aws_stub 'case "$2" in describe-images) echo sha256:d1 ;; get-login-password) echo token ;; *) exit 9 ;; esac'
skopeo_writes '"image-bytes"'
behave ossutil 'trap "" TERM; printf "ossutil-start=%s\n" "$(date +%s)"; PATH=/usr/bin:/bin exec sleep 30'
behave ssh 'echo deployed'
ATTEMPT_ENV="CN_UPLOAD_TIMEOUT_SECONDS=5 CN_UPLOAD_KILL_GRACE_SECONDS=3" attempt v0.2.0 && fail "attempt succeeded despite a stalled upload"
upload_ended=$(date +%s)
upload_started=$(sed -n 's/^ossutil-start=//p' "$tmp/attempt")
if [ -z "$upload_started" ]; then
  fail "upload did not report a start time: $(cat "$tmp/attempt")"
else
  elapsed=$((upload_ended - upload_started))
  [ "$elapsed" -le 6 ] || fail "upload outlived its 5s budget: ${elapsed}s"
fi
[ "$(count '^ossutil')" = 1 ] || fail "upload step did not run: $(cat "$tmp/attempt")"
[ "$(count '^ssh')" = 0 ] || fail "ssh ran after a stalled upload"
clean

if [ "$failures" -gt 0 ]; then printf '%d failure(s)\n' "$failures" >&2; exit 1; fi
