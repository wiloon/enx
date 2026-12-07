#!/usr/bin/env bash
# Runs the China host's forced deploy command with the release tag and the
# SHA-256 of the archive file this job uploaded (computed here from the exact
# bytes on disk). The host key is pinned; SSH options are finite so a dead host
# cannot hang the job. A nonzero exit fails this script; the command's output
# is always printed.
#   usage: deploy-ssh.sh <tag>
#   env:   CN_SSH_KEY_FILE (private key path), CN_KNOWN_HOSTS_FILE (written
#          here), CN_ARCHIVE_DIR (default .)
set -uo pipefail

tag="${1:?usage: deploy-ssh.sh <tag>}"
key="${CN_SSH_KEY_FILE:?CN_SSH_KEY_FILE is required}"
known_hosts="${CN_KNOWN_HOSTS_FILE:?CN_KNOWN_HOSTS_FILE is required}"
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
archive=$(archive_file "$tag")
host=121.43.31.225

sha=$(sha256sum "$archive" | cut -d' ' -f1)
if [ -z "$sha" ]; then
  echo "error: cannot checksum $archive" >&2
  exit 1
fi

printf '%s ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINKkoo7x65nyfWqbtW4J3Q9iq8RiPRrvDE7WWb+woEJo\n' "$host" >"$known_hosts"

ssh -i "$key" \
  -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$known_hosts" \
  -o ConnectTimeout=30 -o ServerAliveInterval=30 -o ServerAliveCountMax=6 \
  "enx-deploy@$host" deploy "$tag" "$sha"
status=$?
if [ "$status" -ne 0 ]; then
  echo "error: China deploy command exited $status for $tag" >&2
fi
exit "$status"
