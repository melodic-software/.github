# .github

Organization-wide community-health defaults for the
[`melodic-software`](https://github.com/melodic-software) GitHub organization.

GitHub falls back to these files for any repository without its own copy, so
editing a fallback policy or template changes org-wide behavior. API-expressible
governance (repository settings, custom properties, rulesets, and labels) lives
as Pulumi IaC in the private `github-iac` repository (deliberately unlinked
because it 404s outside the organization).

## What's here

- **Org-wide fallback policies**: `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`,
  `GOVERNANCE.md`, `SECURITY.md`, and `SUPPORT.md`. Repo-only: `LICENSE`,
  `README.md`, and the org public profile `profile/README.md`.
- **Templates**: `.github/ISSUE_TEMPLATE/` (4 forms synced from
  [`standards`](https://github.com/melodic-software/standards) with
  `.github/standards/issue-body-contract/contract.json`; `config.yml` owned
  here) and `.github/PULL_REQUEST_TEMPLATE.md` (synced from `standards`).
- **CI & scripts**: `automation.json`, `.github/workflows/` (calls
  [`ci-workflows`](https://github.com/melodic-software/ci-workflows);
  `pr-automerge-dependabot-hosted.yml` and `pr-check-managed-files-hosted.yml`
  synced from `standards`), `.github/concurrency-policy.json`,
  `.github/naming-lint.json`, `.github/scripts/`, and `.github/dependabot.yml`.
- **Quality & git config**: `.editorconfig` and `.gitattributes` (synced from
  `standards`), `biome.json`, `.gitignore`, `.git-blame-ignore-revs`, `_typos.toml`,
  `.github/.markdownlint-cli2.jsonc`, and `lefthook.yml` (remote hooks from
  [`claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins)).
- **Agent & convention config**: `AGENTS.md`, `CLAUDE.md`,
  `.claude/settings.json`, `.claude/cloud-bootstrap.sh` (synced from
  `standards`), `docs/conventions/source-control.yaml`,
  `docs/conventions/source-control/commit-convention.yml` (synced),
  `docs/conventions/work-items.yaml`, `docs/conventions/comment-policy.yaml`,
  `docs/conventions/comment-policy.org.yaml` (synced),
  `docs/conventions/harness-config.yaml`, and
  `docs/conventions/ecosystems/*.yaml`.
- **Local & Cloud Agent runner**: `.cursor/` (`.cursor/environment.json`,
  `.cursor/install.sh`, `.cursor/check.sh`, `.cursor/gitleaks-tracked.sh`, and
  their tests).
