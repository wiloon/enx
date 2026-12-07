#!/usr/bin/env bash
# Shared assertions for the *.test.sh files (sourced). A test sets $name before
# each case and $failures=0 once; fail records a failure, pass reports success.
fail() {
  printf 'not ok - %s: %s\n' "$name" "$1" >&2
  failures=$((failures + 1))
}

pass() {
  printf 'ok - %s\n' "$name"
}
