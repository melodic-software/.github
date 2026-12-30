#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

readonly CHECKS_DIR='.github/scripts'
readonly ISSUE_CHOOSER_CONFIG='.github/ISSUE_TEMPLATE/config.yml'

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

run_repo_checks() {
  node --test "$CHECKS_DIR"/*.test.mjs
  node "$CHECKS_DIR/check-repo-rules.mjs"
}

check_issue_chooser() {
  if command -v check-jsonschema >/dev/null 2>&1; then
    check-jsonschema --builtin-schema vendor.github-issue-config "$ISSUE_CHOOSER_CONFIG"
  else
    echo "SKIP: check-jsonschema unavailable; the check of $ISSUE_CHOOSER_CONFIG skipped (CI runs it)" >&2
  fi
}

run_repo_checks
check_issue_chooser
