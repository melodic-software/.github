#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

readonly CHECKS_DIR='.github/scripts'
readonly ISSUE_CHOOSER_CONFIG='.github/ISSUE_TEMPLATE/config.yml'

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

skip() {
  echo "SKIP: $1" >&2
}

run_repo_checks() {
  node --test "$CHECKS_DIR"/*.test.mjs
  node "$CHECKS_DIR/check-repo-rules.mjs"
  node "$CHECKS_DIR/pr-section-drift.mjs"
}

check_issue_forms() {
  local listing
  local -a forms
  if ! listing="$(env -u GITHUB_OUTPUT bash "$CHECKS_DIR/list-issue-forms.sh")"; then
    printf '%s\n' "$listing" >&2
    return 1
  fi
  if command -v check-jsonschema >/dev/null 2>&1; then
    read -ra forms <<<"$listing"
    check-jsonschema --builtin-schema vendor.github-issue-forms "${forms[@]}"
    check-jsonschema --builtin-schema vendor.github-issue-config "$ISSUE_CHOOSER_CONFIG"
  else
    skip "check-jsonschema unavailable; issue-form schema validation skipped (CI runs it)"
  fi
}

node shared-files.mjs
node .shared-files/standards/components/source-syntax/check-source-syntax.mjs '*.sh' '*.mjs' '*.json'
run_repo_checks
check_issue_forms
