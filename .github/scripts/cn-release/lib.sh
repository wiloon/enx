#!/usr/bin/env bash
# Shared by the cn-release scripts (sourced, not run): one place decides the
# archive's file name and path, so build, upload and checksum use the same file.
#   env: CN_COMPONENT (default enx-ui), CN_ARCHIVE_DIR (default .)

# archive_name <tag>: <component>-<tag>.tar.zst
archive_name() { printf '%s-%s.tar.zst\n' "${CN_COMPONENT:-enx-ui}" "$1"; }

# archive_file <tag>: local path of the archive.
archive_file() { printf '%s/%s\n' "${CN_ARCHIVE_DIR:-.}" "$(archive_name "$1")"; }

# archive_key <tag>: OSS object key, <component>/<archive name>.
archive_key() { printf '%s/%s\n' "${CN_COMPONENT:-enx-ui}" "$(archive_name "$1")"; }
