# .github

Organization-wide community-health defaults for the
[`melodic-software`](https://github.com/melodic-software) GitHub organization.

GitHub falls back to these files for any repository without its own, so every
repository inherits one contribution and disclosure workflow.

They are the file-based governance defaults GitHub's API cannot express.
Everything the Pulumi GitHub provider *can* express (repository settings, custom
properties, rulesets, and labels) is infrastructure-as-code in the private
`github-iac` repository. That name is deliberately not a link: it 404s for
readers outside the organization, and the `standards` `lychee.toml` excludes it
from the online link lane for the same reason.

## What's here

- **Policies**: `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `GOVERNANCE.md`,
  `SECURITY.md`, and `SUPPORT.md`. A repository that ships its own copy
  overrides the default; everything else inherits these. `LICENSE` and
  `README.md` apply to this repository only (GitHub does not inherit default
  `LICENSE` files org-wide).
- **Templates**: `.github/ISSUE_TEMPLATE/` (bug report, feature request, task,
  agent-ready work item, and the chooser config that disables blank issues) and
  `.github/PULL_REQUEST_TEMPLATE.md`. The four forms are generated in
  [`standards`](https://github.com/melodic-software/standards/blob/main/components/issue-body-contract/README.md)
  from the issue-body contract and synced here with it
  (`.github/standards/issue-body-contract/contract.json`); edit the contract
  there, never a form here. `config.yml` is this repository's own.
- **Profile**: `profile/README.md` renders as the organization's public profile
  page. Other repositories do not inherit it.
- **This repository's own CI**: `.factory.json`, `.github/workflows/`, and `.github/scripts/`.
  `.factory.json` configures the unified `factory-pr-pipeline.yml` workflow from
  [`ci-workflows`](https://github.com/melodic-software/ci-workflows).
  `pr-require-checks.yml` runs the lint and hygiene lanes, at `@main`, from
  [`ci-workflows`](https://github.com/melodic-software/ci-workflows) and
  aggregates them into the single `CI Status` check the org ruleset requires.
  The pull-request contract itself (Conventional Commits title, `do-not-merge`
  label, issue linkage) is the `check-contract` step inside the `ci-status` job,
  so there are no separate caller workflows for it.
  The `check-pr-sections` lane is a local script (`.github/scripts/pr-section-drift.mjs`
  and its tests) that compares `.github/PULL_REQUEST_TEMPLATE.md` and
  `docs/conventions/source-control.yaml` against the `check-contract` composite at the
  ref `.github/workflows/pr-require-checks.yml` uses.
  The `check-issue-forms` lane (`.github/scripts/issue-form-drift.mjs` and its
  tests) compares the issue forms to the synced contract.
  The gating `check-repo-rules` lane (`.github/scripts/check-repo-rules.mjs` and
  its tests) enforces `# vX.Y.Z` tag comments on SHA-pinned actions and verifies
  that every tracked file is covered by the inventory in this section.
  First-party `melodic-software/*` refs track `@main`; `.github/dependabot.yml`
  keeps the hash-pinned vendor and third-party actions current.
  - Give every hash pin a `# vX.Y.Z` tag comment (enforced by
    `check-repo-rules`). Standards' pin-comment convention also permits a
    short-sha-and-date fallback, but Dependabot reads the current version out of
    that comment, so the fallback form leaves an action silently un-updated.
- **Quality configs**: `.editorconfig` and `.gitattributes` are synced
  from [`standards`](https://github.com/melodic-software/standards);
  `.gitignore` is owned by this repository. Change a lint or hygiene rule in
  `standards`. An edit made directly to a synced file survives only until the
  next sync commit overwrites it. The markdownlint, typos, gitleaks and
  editorconfig-checker lanes read `standards`' own configs at run time, so this
  repository holds no copy of them. `.github/.markdownlint-cli2.jsonc` is not a
  copy: it turns off MD041 (first line a title) for the PR template alone, which
  opens with `Closes #` as the PR body contract requires. `.shellcheckrc` has the same directives as
  the `standards` file plus the reasons for each optional check it leaves off;
  nothing syncs it, so a `standards` directive change must be copied here.
- **Agent config**: `.claude/settings.json` declares the `melodic-software`
  plugin marketplace and the SessionStart hook that runs `.claude/cloud-bootstrap.sh`, itself synced from
  [`standards`](https://github.com/melodic-software/standards)
  and extended per-repo by an optional `.claude/cloud-bootstrap.local.sh`.
  It also denies Read on secret files (env files, secrets directories, and private keys).
  `docs/conventions/source-control.yaml` is the tracked team layer of the
  source-control convention (commit and PR-title pattern, required PR-body
  sections, merge lane), alongside the synced commit-convention record
  `docs/conventions/source-control/commit-convention.yml`; the `tracker` key of
  `docs/conventions/work-items.yaml`
  binds the work-items tracker provider. The source-control settings and the
  tracker binding each resolve an optional gitignored local overlay for
  per-operator deviations; the binding's overlay is
  `docs/conventions/work-items.local.yaml`.
  `.claude/ai-slop.json` configures the AI-writing audit for this repository;
  the pull-request body contract is `standards`'
  [filing PRs and issues](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md).
  `docs/conventions/ecosystems/*.yaml` (bash, markdown, yaml, typescript, cross-cutting)
  are owned here: each replaces the toolchain plugin's bundled build, test and
  lint commands for its ecosystem with the ones
  `.github/workflows/pr-require-checks.yml` runs.
  `docs/conventions/comment-policy.yaml` lists the files the
  `claude-code-plugins` comment lint skips here, each with its reason inline;
  the posture and lint level come from `docs/conventions/comment-policy.org.yaml`,
  synced from `standards`.
  `docs/conventions/harness-config.yaml` is the team layer of the `harness-config`
  plugin's settings: its `suppressions` record the audit findings this repository
  keeps on purpose, each with its reason.
  `CLAUDE.md` is the agent-loaded entry point: it routes to this file rather
  than restating it, and carries only what no other file states.
  `AGENTS.md` holds the `## Code Review Rules` section the Codex pull-request
  reviewer reads, in the shape `standards` defines in
  [`components/code-review-rules/`](https://github.com/melodic-software/standards/blob/main/components/code-review-rules/README.md).
- **Git hooks**: `lefthook.yml` holds one `remotes:` entry that runs every
  hook plugin's commit-msg, pre-commit and pre-push hooks from
  [`claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins)
  (its root `lefthook-remote.yml`) once a clone runs `lefthook install`. The
  hook scripts are owned there; change them in that repository.
  `.git-blame-ignore-revs` lists formatter-only commits for blame to skip.
- **Cloud Agent environment**: `.cursor/environment.json` is the repo-managed
  [Cursor Cloud Agent](https://cursor.com/docs/cloud-agent/setup) config and the
  highest-precedence environment source. Its `install` runs `.cursor/install.sh`
  with `MELODIC_HYGIENE_SYSTEM=1`, which installs the same lint/hygiene tools
  `.github/workflows/pr-require-checks.yml` runs into `/usr/local/bin`,
  each pinned to the version the `ci-workflows` action at `main` uses, so
  `.cursor/check.sh` reproduces the gating CI lanes and
  their `ci-status` aggregate locally, plus the advisory `check-pr-sections`
  and `check-issue-forms`.
  A direct run of `.cursor/install.sh` installs into `~/.local/bin` and does not
  write outside the home directory, even when passwordless sudo is available.
  `.cursor/install-prefix.test.sh` locks that placement rule.
  The gitleaks lane runs `.cursor/gitleaks-tracked.sh`, which scans only tracked
  files, as CI's fresh checkout does; `.cursor/gitleaks-tracked.test.mjs` locks
  that and skips when gitleaks is not installed.

The inventory above covers every tracked file, enforced by the
`check-repo-rules` lane (`.github/scripts/check-repo-rules.mjs`) and
`.cursor/check.sh`. When a file is added or removed, update this section in the
same change.

Editing a policy here changes it for every repository that has not overridden
it, so treat these files as org-wide.
