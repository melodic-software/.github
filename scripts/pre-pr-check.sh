#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

readonly SHELL_PATHSPEC='*.sh'
readonly MODULE_PATHSPEC='*.mjs'
readonly JSON_PATHSPEC='*.json'
readonly CHECKS_DIR='.github/scripts'
readonly ISSUE_CHOOSER_CONFIG='.github/ISSUE_TEMPLATE/config.yml'

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

skip() {
  echo "SKIP: $1" >&2
}

list_tracked() {
  local files
  files="$(git ls-files "$1")"
  if [[ -z "$files" ]]; then
    echo "pre-pr-check: git ls-files returned no files for $1" >&2
    return 1
  fi
  printf '%s\n' "$files"
}

check_shell_syntax() {
  local files f
  files="$(list_tracked "$SHELL_PATHSPEC")"
  while IFS= read -r f; do
    if [[ -f "$f" ]]; then
      bash -n "$f"
    fi
  done <<<"$files"
}

check_module_syntax() {
  local files f
  files="$(list_tracked "$MODULE_PATHSPEC")"
  while IFS= read -r f; do
    if [[ -f "$f" ]]; then
      node --check "$f"
    fi
  done <<<"$files"
}

check_json_syntax() {
  node -e '
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const files = execFileSync("git", ["ls-files", "-z", process.argv[1]], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
for (const file of files) {
  if (!fs.existsSync(file)) continue;
  try {
    JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    console.error("pre-pr-check: invalid JSON in " + file + ": " + error.message);
    process.exitCode = 1;
  }
}
' "$JSON_PATHSPEC"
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

check_shell_syntax
check_module_syntax
check_json_syntax
run_repo_checks
check_issue_forms
