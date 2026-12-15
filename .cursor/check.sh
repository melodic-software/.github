#!/usr/bin/env bash
set -uo pipefail

top="$(git rev-parse --show-toplevel)" && cd -- "$top" || exit 1

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) PATH="$HOME/.local/bin:$PATH" ;;
esac

std="${STANDARDS_DIR:-$(git config --path --get ghq.root || printf '%s' "$HOME/ghq")/github.com/melodic-software/standards}"

PASSED=()
FAILED=()

heading() { printf '\n\033[1m── %s ──\033[0m\n' "$1" >&2; }

run_lane() {
  local name="$1"
  shift
  heading "$name"
  if "$@"; then
    PASSED+=("$name")
    printf '\033[32m✓ %s\033[0m\n' "$name" >&2
  else
    FAILED+=("$name")
    printf '\033[31m✗ %s\033[0m\n' "$name" >&2
  fi
}

# typos skips hidden files and directories by default, so hidden tracked files are named:
# https://github.com/crate-ci/typos/blob/master/docs/reference.md
lane_typos() {
  local hidden=() path
  while IFS= read -r -d '' path; do
    [[ "$path" == .* && -f "$path" ]] && hidden+=("$path")
  done < <(git ls-files -z)
  typos --config "$std/_typos.toml" . "${hidden[@]}"
}

lane_jsonschema() {
  local rc=0 forms=() f
  check-jsonschema --builtin-schema vendor.dependabot .github/dependabot.yml || rc=1
  check-jsonschema --builtin-schema vendor.github-workflows .github/workflows/*.yml || rc=1
  for f in .github/ISSUE_TEMPLATE/*.yml .github/ISSUE_TEMPLATE/*.yaml; do
    [[ -e "$f" && "$(basename -- "$f")" != config.yml ]] && forms+=("$f")
  done
  if [[ ${#forms[@]} -eq 0 ]]; then
    echo "No issue forms (*.yml/*.yaml other than config.yml) found under .github/ISSUE_TEMPLATE/." >&2
    return 1
  fi
  check-jsonschema --builtin-schema vendor.github-issue-forms "${forms[@]}" || rc=1
  check-jsonschema --builtin-schema vendor.github-issue-config \
    .github/ISSUE_TEMPLATE/config.yml || rc=1
  check-jsonschema --schemafile https://json.schemastore.org/claude-code-settings.json \
    .claude/settings.json || rc=1
  check-jsonschema --schemafile https://raw.githubusercontent.com/melodic-software/ci-workflows/main/schemas/v1/automation.schema.json \
    automation.json || rc=1
  check-jsonschema --schemafile https://raw.githubusercontent.com/melodic-software/standards/main/components/concurrency-policy/concurrency-policy.schema.json \
    .github/concurrency-policy.json || rc=1
  check-jsonschema --schemafile https://raw.githubusercontent.com/melodic-software/standards/main/components/github-actions-conventions/repository-config.schema.json \
    .github/naming-lint.json || rc=1
  return "$rc"
}

lane_shellcheck() {
  local files=() f rc=0
  while IFS= read -r -d '' f; do
    files+=("$f")
  done < <(git ls-files -z -- '*.sh' '*.bash')
  if [[ ${#files[@]} -eq 0 ]]; then
    echo "no tracked shell scripts to lint"
  else
    shellcheck --rcfile "$std/.shellcheckrc" "${files[@]}" || rc=1
  fi
  bash .cursor/install-prefix.test.sh || rc=1
  return "$rc"
}

lane_editorconfig() {
  local ec_bin
  if command -v ec >/dev/null 2>&1; then
    ec_bin=ec
  elif command -v editorconfig-checker >/dev/null 2>&1; then
    ec_bin=editorconfig-checker
  else
    echo "editorconfig-checker: neither ec nor editorconfig-checker found on PATH" >&2
    return 1
  fi
  "$ec_bin" -config "$std/.editorconfig-checker.json"
}

# `git add --renormalize` reads the working tree (implies -u), so this renormalizes in a throwaway worktree:
# https://git-scm.com/docs/git-add#Documentation/git-add.txt---renormalize
lane_eol() {
  local tmp gitdir before after drift rc=0
  tmp="$(mktemp -d)" || return 1
  gitdir="$(git rev-parse --absolute-git-dir)" &&
    mkdir -p "$tmp/wt" &&
    cp -- "$(git rev-parse --git-path index)" "$tmp/index" &&
    before="$(GIT_DIR="$gitdir" GIT_INDEX_FILE="$tmp/index" git write-tree)" &&
    GIT_DIR="$gitdir" GIT_INDEX_FILE="$tmp/index" GIT_WORK_TREE="$tmp/wt" git checkout-index --all &&
    GIT_DIR="$gitdir" GIT_INDEX_FILE="$tmp/index" GIT_WORK_TREE="$tmp/wt" git add --renormalize -- . &&
    after="$(GIT_DIR="$gitdir" GIT_INDEX_FILE="$tmp/index" git write-tree)" || rc=1
  rm -rf "$tmp"
  [[ "$rc" -eq 0 ]] || return 1
  if ! drift="$(git diff --name-only "$before" "$after")"; then
    echo "check-line-endings: git diff failed; cannot tell whether the index has EOL drift" >&2
    return 1
  fi
  if [[ -n "$drift" ]]; then
    echo "EOL drift (fix: git add --renormalize . && git commit):" >&2
    printf '%s\n' "$drift" >&2
    return 1
  fi
  echo "index EOL clean"
}

lane_gitleaks() {
  local rc=0
  node --test .cursor/gitleaks-tracked.test.mjs || rc=1
  bash .cursor/gitleaks-tracked.sh "$std/.gitleaks.toml" || rc=1
  return "$rc"
}

lane_markdown() {
  git ls-files -z -- '*.md' | xargs -0 markdownlint-cli2 --config "$std/.markdownlint-cli2.jsonc"
}

lane_links() {
  git ls-files -z -- '*.md' | xargs -0 lychee --offline --no-progress --config "$std/lychee.toml"
}

lane_repo_rules() {
  local rc=0
  node --test .github/scripts/check-repo-rules.test.mjs || rc=1
  node .github/scripts/check-repo-rules.mjs || rc=1
  return "$rc"
}

lane_pr_section_drift() {
  local rc=0
  node --test .github/scripts/pr-section-drift.test.mjs || rc=1
  node .github/scripts/pr-section-drift.mjs || rc=1
  return "$rc"
}

lane_issue_form_drift() {
  local rc=0
  node --test .github/scripts/issue-form-drift.test.mjs || rc=1
  node .github/scripts/issue-form-drift.mjs || rc=1
  return "$rc"
}

run_lane markdownlint lane_markdown
run_lane typos lane_typos
run_lane editorconfig-checker lane_editorconfig
run_lane gitleaks lane_gitleaks
run_lane check-links lane_links
run_lane actionlint actionlint -color
run_lane jsonschema lane_jsonschema
run_lane shellcheck lane_shellcheck
run_lane check-line-endings lane_eol
run_lane check-repo-rules lane_repo_rules

heading check-pr-sections
lane_pr_section_drift || printf '\033[33m! check-pr-sections (advisory)\033[0m\n' >&2
heading check-issue-forms
lane_issue_form_drift || printf '\033[33m! check-issue-forms (advisory)\033[0m\n' >&2

heading ci-status
printf 'passed: %d   failed: %d\n' "${#PASSED[@]}" "${#FAILED[@]}" >&2
if [[ ${#FAILED[@]} -gt 0 ]]; then
  printf 'failing lanes: %s\n' "${FAILED[*]}" >&2
  exit 1
fi
printf '\033[32mall lanes passed\033[0m\n' >&2
