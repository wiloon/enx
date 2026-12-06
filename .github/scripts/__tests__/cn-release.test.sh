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

failures=0
name=""
tmp=""
trap '[ -z "$tmp" ] || rm -rf "$tmp"' EXIT

fail() { printf 'not ok - %s: %s\n' "$name" "$1" >&2; failures=$((failures + 1)); }
pass() { printf 'ok - %s\n' "$name"; }

# fresh makes a sandbox with stub commands in $tmp/bin and an empty call log.
fresh() {
  [ -z "$tmp" ] || rm -rf "$tmp"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/cn-release-test.XXXXXX")
  mkdir -p "$tmp/bin" "$tmp/work"
  : >"$tmp/calls"
  for cmd in sleep skopeo ssh ossutil timeout; do
    cat >"$tmp/bin/$cmd" <<STUB
#!/usr/bin/env bash
printf '%s %s\n' "$cmd" "\$*" >>"$tmp/calls"
if [ -x "$tmp/behave-$cmd" ]; then exec "$tmp/behave-$cmd" "\$@"; fi
STUB
    chmod +x "$tmp/bin/$cmd"
  done
  # timeout runs the command after dropping its duration argument.
  cat >"$tmp/behave-timeout" <<'STUB'
#!/usr/bin/env bash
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

calls() { cat "$tmp/calls"; }
count() { grep -c -- "$1" "$tmp/calls" || true; }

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
# aws stub: first call reports a missing image, then returns a digest.
aws_stub() { # aws_stub <body>
  cat >"$tmp/bin/aws" <<STUB
#!/usr/bin/env bash
printf 'aws %s\n' "\$*" >>"$tmp/calls"
n=\$(grep -c '^aws ' "$tmp/calls")
$1
STUB
  chmod +x "$tmp/bin/aws"
}
export CN_ECR_REPOSITORY=enx-ui

name="wait-ecr: missing tag then manifest prints the digest once"; fresh
aws_stub 'if [ "$n" -lt 2 ]; then echo "An error occurred (ImageNotFoundException) when calling the DescribeImages operation" >&2; exit 254; fi; echo sha256:abc123'
out=$(CN_ECR_WAIT_SECONDS=600 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 2>/dev/null)
[ "$out" = "sha256:abc123" ] || fail "digest output: $out"
[ "$(count '^aws ')" = 2 ] || fail "expected 2 aws calls"
[ "$(count '^sleep 5')" = 1 ] || fail "expected one 5s poll"
calls | grep -q 'imageTag=v0.2.0' || fail "exact tag not queried"
[ "$(count '^aws ')" = 2 ] && pass

name="wait-ecr: tag that stays absent fails at the deadline"; fresh
aws_stub 'echo "An error occurred (ImageNotFoundException)" >&2; exit 254'
if CN_ECR_WAIT_SECONDS=20 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 >"$tmp/out" 2>"$tmp/err"; then fail "succeeded"
elif grep -q 'did not appear' "$tmp/err" && [ "$(count '^sleep')" -ge 3 ] && [ "$(count '^sleep')" -le 5 ]; then pass
else fail "no timeout message or wrong poll count: $(cat "$tmp/err") / $(count '^sleep')"; fi

name="wait-ecr: registry error other than missing image fails at once"; fresh
aws_stub 'echo "An error occurred (AccessDeniedException)" >&2; exit 254'
if CN_ECR_WAIT_SECONDS=600 CN_ECR_POLL_SECONDS=5 bash "$scripts/wait-ecr.sh" v0.2.0 >/dev/null 2>"$tmp/err"; then fail "succeeded"
elif [ "$(count '^sleep')" = 0 ] && grep -q 'AccessDenied' "$tmp/err"; then pass
else fail "polled or hid the error: $(cat "$tmp/err")"; fi

# ---- build-archive ---------------------------------------------------------
name="build-archive: one copy of the digest into enx-ui:<tag>, sha of compressed bytes"; fresh
aws_stub 'echo token123'
behave skopeo 'for a; do last=$a; done; printf "image-bytes" >"${last#docker-archive:}"; :'
# the archive destination is docker-archive:<path>:enx-ui:<tag>; strip to the path
behave skopeo 'dest=${@: -1}; p=${dest#docker-archive:}; p=${p%%:*}; printf "image-bytes" >"$p"'
out=$(cd "$tmp/work" && CN_ECR_REGISTRY=reg.example CN_UI_IMAGE=reg.example/enx-ui CN_ARCHIVE_DIR="$tmp/work" bash "$scripts/build-archive.sh" v0.2.0 sha256:abc123 2>/dev/null)
file="$tmp/work/enx-ui-v0.2.0.tar.zst"
expected=$(sha256sum "$file" | cut -d' ' -f1)
[ -f "$file" ] || fail "archive missing"
[ "$out" = "$expected" ] || fail "printed checksum '$out' != '$expected'"
zstd -dc "$file" 2>/dev/null | grep -q image-bytes || fail "archive is not zstd of the docker-archive"
[ "$(count '^skopeo copy')" = 1 ] || fail "expected one skopeo copy"
calls | grep -q 'docker://reg.example/enx-ui@sha256:abc123' || fail "digest source not used"
calls | grep -q ':enx-ui:v0.2.0' || fail "archive tag not enx-ui:v0.2.0"
[ "$(count '^skopeo copy')" = 1 ] && pass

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
case "$line" in *" stat "*|*" ls "*) fail "reads before write: $line" ;; esac
grep -q '^timeout 480 ' "$tmp/calls" || fail "upload deadline missing: $(calls)"
[ "$(count '^ossutil')" = 1 ] && pass

name="upload failure is a failure"; setup_release
behave ossutil 'exit 3'
bash "$scripts/upload-oss.sh" v0.2.0 >/dev/null 2>&1 && fail "succeeded" || pass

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
[ "$failures" = 0 ] && pass

name="deploy: failed ssh fails the job and shows output"; setup_release
behave ssh 'echo rollback-happened; exit 7'
out=$(bash "$scripts/deploy-ssh.sh" v0.2.0 2>&1) && fail "succeeded" || {
  case "$out" in *rollback-happened*) pass ;; *) fail "output hidden: $out" ;; esac
}

name="deploy: ssh gets the checksum build-archive printed for the uploaded bytes"; setup_release
behave ssh 'echo ok'
behave skopeo 'dest=${@: -1}; p=${dest#docker-archive:}; p=${p%%:*}; printf "image-bytes" >"$p"'
aws_stub 'echo token'
printed=$(CN_UI_IMAGE=reg.example/enx-ui bash "$scripts/build-archive.sh" v0.2.0 sha256:d1 2>/dev/null)
bash "$scripts/upload-oss.sh" v0.2.0 >/dev/null 2>&1 || fail "upload failed"
bash "$scripts/deploy-ssh.sh" v0.2.0 >/dev/null 2>&1 || fail "deploy failed"
grep -q "deploy v0.2.0 $printed\$" "$tmp/calls" && pass || fail "ssh did not get $printed: $(calls)"

name="deploy: missing archive fails before ssh"; setup_release
rm -f "$tmp/work/enx-ui-v0.2.0.tar.zst"
bash "$scripts/deploy-ssh.sh" v0.2.0 >/dev/null 2>&1 && fail "succeeded"
[ "$(count '^ssh')" = 0 ] && pass || fail "ssh ran"

# ---- workflow YAML ---------------------------------------------------------
# Structure checks on the real file (PyYAML-free: plain greps on stable lines).
wf() { grep -q -- "$1" "$workflow" || fail "workflow lacks: $1"; }
name="workflow: trigger, gate, permissions, concurrency, timeout"; fresh
wf "^      - 'v\*'"
wf "if: github.event_name == 'push' && github.ref_type == 'tag' && vars.CN_DEPLOY_ENABLED == 'true'"
wf "id-token: write"
wf "group: production-cn"
wf "cancel-in-progress: false"
wf "timeout-minutes: 20"
wf "role-to-assume: acs:ram::1531895061985946:role/enx-releases-uploader"
wf "configure-aliyun-credentials-action@1e5248c8d5d93a8781ac344a68e19a43341e79e6"
grep -q '^on:' "$workflow" && ! grep -q 'workflow_dispatch:' "$workflow" || fail "dispatch trigger present"
grep -Eq '^\s+environment:' "$workflow" && fail "workflow sets environment:"
grep -Eq '^\s+branches:' "$workflow" && fail "branch trigger present"
[ "$failures" = 0 ] && pass

# Step order in the job: tag validation precedes every credentials step and
# script; upload and deploy are plain sequential steps (no always()/failure()
# condition), so a failed upload skips SSH.
name="workflow: validation first, steps sequential, retry uses ref_name"; fresh
steps=$(grep -nE '^ +(- )?uses: |cn-release/[a-z-]+\.sh' "$workflow")
order=$(printf '%s\n' "$steps" | grep -oE 'validate-tag|configure-aws-credentials|wait-ecr|build-archive|configure-aliyun|upload-oss|deploy-ssh' | tr '\n' ' ')
[ "$order" = "validate-tag configure-aws-credentials wait-ecr build-archive configure-aliyun upload-oss deploy-ssh " ] || fail "step order: $order"
grep -Eq 'if: .*(always|failure|cancelled)\(\)' "$workflow" && fail "a step runs after failure"
grep -q 'github.ref_name' "$workflow" || fail "tag not taken from github.ref_name"
grep -q 'inputs.tag' "$workflow" && fail "workflow uses inputs.tag"
grep -q 'ENX_CN_DEPLOY_SSH_KEY' "$workflow" || fail "ssh secret missing"
[ "$failures" = 0 ] && pass

if [ "$failures" -gt 0 ]; then printf '%d failure(s)\n' "$failures" >&2; exit 1; fi
