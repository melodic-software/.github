#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

forms_dir="${1:-.github/ISSUE_TEMPLATE}"
forms=()
for form in "$forms_dir"/*.yml "$forms_dir"/*.yaml; do
  if [[ "${form##*/}" == config.yml ]]; then
    continue
  fi
  # Refusing whitespace/glob metacharacters keeps forms from being dropped silently by check-jsonschema's word-split/re-glob:
  # https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-jsonschema/run.sh#L34-L35
  if [[ "$form" == *[[:space:]*?[]* ]]; then
    echo "::error::Issue-form path is unsafe for check-jsonschema word-split/re-glob: $form"
    exit 1
  fi
  forms+=("$form")
done

if [[ ${#forms[@]} -eq 0 ]]; then
  echo "::error::No issue forms found under ${forms_dir}/."
  exit 1
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "files=${forms[*]}" >>"$GITHUB_OUTPUT"
else
  printf '%s\n' "${forms[*]}"
fi
