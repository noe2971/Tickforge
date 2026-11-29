#!/usr/bin/env bash
# Runs the viewer's pure-logic tests (tests/js/*.test.js) with Node's built-in
# test runner. Used by both CI and scripts/check.sh, so they run the same thing.
#
# The shell expands the file list and Node gets explicit file paths. This works
# on every Node version: `node --test tests/js` (a bare directory) is searched
# on Node 23+ but fails on Node 22 with MODULE_NOT_FOUND, because Node 22 tries
# to load the directory as a single file.
#
# Finding no test files is an error, not a pass: a quoted glob that matches
# nothing makes Node report "tests 0" and exit 0, which would hide moved or
# deleted tests.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

shopt -s nullglob
files=(tests/js/*.test.js)
if (( ${#files[@]} == 0 )); then
    echo "error: no viewer test files found (expected tests/js/*.test.js)" >&2
    exit 1
fi

exec node --test "${files[@]}"
