# .github

Organization-wide community-health defaults for the
[`melodic-software`](https://github.com/melodic-software) GitHub organization.

GitHub falls back to these files for any repository without its own copy, so
editing a fallback policy or template changes org-wide behavior. API-expressible
governance (repository settings, custom properties, rulesets, and labels) lives
as Pulumi IaC in the private `github-iac` repository (deliberately unlinked
because it 404s outside the organization).
