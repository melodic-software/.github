# Review policy

Repository-specific review policy for `melodic-software/.github` (public organization-wide community-health fallbacks, profile README, and default issue/PR templates). Inherits the organization four-axis baseline and owner stop contract in [`standards/review/policy-defaults.md`](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md).

## Risk

- **Org-wide fallback blast radius:** GitHub serves `SECURITY.md`, `GOVERNANCE.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, and `.github/` templates across every repository lacking a local override. Any weakening of security reporting instructions (`SECURITY.md`), vulnerability disclosure channels, or PR/issue contract gates requires full-severity review.
- **Public-repository trust boundary:** This repository is public. Never expose private repository URLs, internal hostnames, credentials, tokens, or workflows that execute untrusted fork code with privileged secrets or billable compute.

## Architecture

- **Governance ownership split:** Keep org-wide community-health fallbacks and `profile/README.md` here; keep synced templates, git configs, and policy components sourced from [`melodic-software/standards`](https://github.com/melodic-software/standards) without local drift; keep API-expressible repository settings, rulesets, and labels in the organization's private GitHub IaC repository.
- **Template and convention integrity:** Keep `.github/ISSUE_TEMPLATE/`, `.github/PULL_REQUEST_TEMPLATE.md`, and `docs/conventions/` valid against schema, markdownlint, and policy-ratchet checks.

## Decisions

- Escalate changes to public governance commitments (`GOVERNANCE.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `LICENSE`), public organization positioning (`profile/README.md`), or org-wide contributor workflow contracts (`CONTRIBUTING.md`).
- Routine synced template refreshes, broken-link fixes, and convention metadata maintenance proceed autonomously.

## Break-glass

- Inherits [`policy-defaults.md`](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md) for red-`main` reverts and urgent `SECURITY.md` disclosure fixes labeled `break-glass` once deterministic checks pass; never relaxes public-repo secret scanning, workflow trigger guards, or `docs/review/policy.md` self-edit review.
