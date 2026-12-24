#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

forms_dir="${1:-.github/ISSUE_TEMPLATE}"
forms_source="melodic-software/standards components/issue-body-contract/forms/"
forms=()
for form in "$forms_dir"/*.yml "$forms_dir"/*.yaml; do
  if [[ "${form##*/}" == config.yml ]]; then
    continue
  fi
  if [[ "${form##*/}" == config.yaml ]]; then
    echo "::error::$form is not an issue form: it has the wrong name for the template chooser config, config.yml. Fix: rename it to config.yml; if config.yml exists too, move the settings you need there and delete $form. Not a fix: adding it to the forms in melodic-software/standards, or skipping it in .github/scripts/list-issue-forms.sh."
    exit 1
  fi
  # Refusing whitespace/glob metacharacters keeps forms from being dropped silently by check-jsonschema's word-split/re-glob:
  # https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-jsonschema/run.sh#L34-L35
  if [[ "$form" == *[[:space:]*?[]* ]]; then
    echo "::error::Issue-form path is unsafe for check-jsonschema word-split/re-glob: $form. Fix: rename the file to its name in $forms_source; name a new form there with only letters, digits and hyphens. Not a fix: skipping the file or removing this test in .github/scripts/list-issue-forms.sh."
    exit 1
  fi
  forms+=("$form")
done

if [[ ${#forms[@]} -eq 0 ]]; then
  echo "::error::No issue forms found under ${forms_dir}/. Fix: restore every form from $forms_source. Not a fix: adding an empty form, or removing this check."
  exit 1
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "files=${forms[*]}" >>"$GITHUB_OUTPUT"
else
  printf '%s\n' "${forms[*]}"
fi
