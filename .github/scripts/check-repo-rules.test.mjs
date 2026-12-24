import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ADVISORY_JOBS,
  checkActionPinComments,
  checkCiStatusNeeds,
  checkIssueFormSource,
  checkReadmeInventory,
  checkTrackedTestsExecuted,
  checkUnlinkedPrivateRepos,
  PRIVATE_UNLINKED_REPOS,
} from "./check-repo-rules.mjs";

const VALID_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const NEEDS_STATUS = `"needs-status": ${"$"}{{ toJSON(needs) }}`;
const NEEDS_STATUS_OPTION = `          options-json: '{${NEEDS_STATUS}}'`;

function scopedWorkflow({ gate = "schemas", options }) {
  return [
    "jobs:",
    "  run-checks:",
    "    uses: ./checks.yml",
    "  validate-schemas:",
    "    needs: run-checks",
    `    if: ${"$"}{{ !cancelled() && !contains(needs.run-checks.outputs.results, '"${gate}":"false"') }}`,
    "    runs-on: ubuntu-latest",
    "  ci-status:",
    "    needs: [run-checks, validate-schemas]",
    "    steps:",
    "      - with:",
    "          options-json: |",
    "            {",
    ...options.map((line) => `              ${line}`),
    "            }",
  ].join("\n");
}

function ciStatusWorkflow({ jobs, needs, report = NEEDS_STATUS_OPTION }) {
  return [
    "jobs:",
    ...jobs.flatMap((job) => [`  ${job}:`, "    runs-on: ubuntu-latest"]),
    "  ci-status:",
    ...needs,
    "    steps:",
    "      - with:",
    report,
  ].join("\n");
}

describe("checkActionPinComments", () => {
  it("accepts SHA-pinned actions with # vX.Y.Z comments, tag pins, and melodic-software/*@main refs", () => {
    const workflow = [
      "jobs:",
      "  lint:",
      "    steps:",
      `      - uses: actions/checkout@${VALID_SHA} # v7.0.1`,
      "      - uses: actions/checkout@v7",
      "      - uses: melodic-software/ci-workflows/.github/actions/actionlint@main",
      "      - uses: ./local-action",
      "      # uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    ].join("\n");
    assert.deepEqual(checkActionPinComments({ ".github/workflows/ci.yml": workflow }), []);
  });

  it("rejects SHA-pinned actions without a tag comment and explains Dependabot reads it", () => {
    const workflow = ["steps:", `  - uses: actions/checkout@${VALID_SHA}`].join("\n");
    const errors = checkActionPinComments({
      ".github/workflows/ci.yml": workflow,
    });
    assert.equal(errors.length, 1);
    assert.equal(errors[0].file, ".github/workflows/ci.yml");
    assert.equal(errors[0].line, 2);
    assert.match(errors[0].message, /# vX\.Y\.Z/);
    assert.match(errors[0].message, /Dependabot/);
  });

  it("rejects short-sha-and-date fallback and major-only comments", () => {
    const workflow = [
      "steps:",
      `  - uses: actions/checkout@${VALID_SHA} # 3d3c42e (2026-01-01)`,
      `  - uses: actions/setup-node@${VALID_SHA} # v7`,
    ].join("\n");
    const errors = checkActionPinComments({
      ".github/actions/foo/action.yml": workflow,
    });
    assert.equal(errors.length, 2);
    assert.deepEqual(
      errors.map((e) => e.line),
      [2, 3],
    );
  });
});

describe("checkCiStatusNeeds", () => {
  it("passes when every non-advisory job is in ci-status.needs (flow list) and results aggregates needs", () => {
    const workflow = [
      "name: PR Require Checks",
      "jobs:",
      "  markdownlint:",
      "    runs-on: ubuntu-latest",
      "  shellcheck:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: |",
      "          not-a-job:",
      "            echo hi",
      "  check-pr-sections:",
      "    runs-on: ubuntu-latest",
      "  check-issue-forms:",
      "    runs-on: ubuntu-latest",
      "  ci-status:",
      "    needs: [markdownlint, shellcheck, check-pr-sections, check-issue-forms]",
      "    steps:",
      "      - uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/report-ci-status@main",
      "        with:",
      NEEDS_STATUS_OPTION,
    ].join("\n");
    assert.deepEqual(checkCiStatusNeeds(workflow), []);
    assert.deepEqual([...ADVISORY_JOBS], []);
  });

  it("passes with block-sequence needs", () => {
    const workflow = ciStatusWorkflow({
      jobs: ["lint", "test"],
      needs: ["    needs:", "      - lint", "      - test"],
    });
    assert.deepEqual(checkCiStatusNeeds(workflow, new Set()), []);
  });

  it("fails when a non-advisory job is missing from ci-status.needs", () => {
    const workflow = ciStatusWorkflow({
      jobs: ["lint", "forgotten-lane"],
      needs: ["    needs: [lint]"],
    });
    const errors = checkCiStatusNeeds(workflow);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].line, 4);
    assert.match(errors[0].message, /forgotten-lane/);
  });

  it("fails on duplicate or unknown job IDs in ci-status.needs", () => {
    const workflow = ciStatusWorkflow({
      jobs: ["lint"],
      needs: ["    needs: [lint, lint, ghost-lane]"],
    });
    const errors = checkCiStatusNeeds(workflow);
    assert.equal(errors.length, 2);
    assert.ok(errors.some((e) => /duplicate.*lint/i.test(e.message)));
    assert.ok(errors.some((e) => /unknown.*ghost-lane/i.test(e.message)));
  });

  it("fails when ci-status does not pass toJSON(needs) as needs-status", () => {
    const workflow = ciStatusWorkflow({
      jobs: ["lint"],
      needs: ["    needs: [lint]"],
      report: `          results: ${"$"}{{ join(needs.*.result, ' ') }}`,
    });
    const errors = checkCiStatusNeeds(workflow);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].line, 4);
    assert.match(errors[0].message, /toJSON\(needs\)/);
  });

  it("passes when each scoped job maps to the scope that its condition reads", () => {
    const options = [`${NEEDS_STATUS},`, '"scope-map": {', '  "validate-schemas": "schemas"', "}"];
    assert.deepEqual(checkCiStatusNeeds(scopedWorkflow({ options })), []);
  });

  it("fails when ci-status passes every skipped job", () => {
    const options = [
      '"treat-skipped-as": "pass",',
      `${NEEDS_STATUS},`,
      '"scope-map": {"validate-schemas": "schemas"}',
    ];
    const errors = checkCiStatusNeeds(scopedWorkflow({ options }));
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /treat-skipped-as/);
  });

  it("fails when a scoped job is unmapped or mapped to another scope", () => {
    const unmapped = checkCiStatusNeeds(scopedWorkflow({ options: [NEEDS_STATUS] }));
    assert.equal(unmapped.length, 1);
    assert.equal(unmapped[0].line, 4);
    assert.match(unmapped[0].message, /validate-schemas.*\(schemas\), got none/);

    const options = [`${NEEDS_STATUS},`, '"scope-map": {"validate-schemas": "schemas"}'];
    const mismatched = checkCiStatusNeeds(scopedWorkflow({ gate: "workflows", options }));
    assert.equal(mismatched.length, 1);
    assert.match(mismatched[0].message, /\(workflows\), got schemas/);
  });

  it("fails when a job that always runs may pass when skipped", () => {
    const options = [
      `${NEEDS_STATUS},`,
      '"scope-map": {"validate-schemas": "schemas", "run-checks": "schemas"}',
    ];
    const errors = checkCiStatusNeeds(scopedWorkflow({ options }));
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /run-checks.*\(none\), got schemas/);
  });

  it("ends the last job at the next top-level key", () => {
    const workflow = [
      "jobs:",
      "  ci-status:",
      "    needs: []",
      "env:",
      `  options-json: '{${NEEDS_STATUS}}'`,
    ].join("\n");
    assert.deepEqual(checkCiStatusNeeds(workflow), [
      {
        line: 2,
        message:
          "ci-status options-json must pass toJSON(needs) as needs-status. Fix: set it so. Not a fix: listing the results by hand.",
      },
    ]);
  });

  it("fails when ci-status job is missing", () => {
    const workflow = ["jobs:", "  lint:", "    runs-on: ubuntu-latest"].join("\n");
    const errors = checkCiStatusNeeds(workflow);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /ci-status/);
  });
});

describe("checkIssueFormSource", () => {
  const generated =
    "# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json.\nname: Task\n";

  it("accepts the generated forms, the chooser config, and files outside the form folder", () => {
    const files = {
      ".github/ISSUE_TEMPLATE/task.yml": generated,
      ".github/ISSUE_TEMPLATE/config.yml": "blank_issues_enabled: false\n",
      ".github/workflows/ci.yml": "name: CI\n",
    };
    assert.deepEqual(checkIssueFormSource(files), []);
  });

  it("rejects a form that standards did not generate", () => {
    const errors = checkIssueFormSource({
      ".github/ISSUE_TEMPLATE/rogue.yml": "name: Rogue\nlabels: [needs-triage]\n",
      ".github/ISSUE_TEMPLATE/legacy.md":
        "---\nname: Legacy\n---\n# Not generated from melodic-software/standards\n",
    });
    assert.deepEqual(
      errors.map(({ file, line }) => ({ file, line })),
      [
        { file: ".github/ISSUE_TEMPLATE/rogue.yml", line: 1 },
        { file: ".github/ISSUE_TEMPLATE/legacy.md", line: 1 },
      ],
    );
    assert.match(errors[0].message, /Fix: .*Not a fix: /);
  });
});

describe("checkUnlinkedPrivateRepos", () => {
  it("passes on unlinked repo names, public org URLs, and fenced code blocks", () => {
    const files = {
      "README.md": [
        "Settings live in `github-iac` (unlinked on purpose).",
        "Rules live in [`standards`](https://github.com/melodic-software/standards).",
        "Not a match: https://github.com/melodic-software/github-iac-public",
        "```markdown",
        "https://github.com/melodic-software/github-iac",
        "```",
      ].join("\n"),
    };
    assert.deepEqual(checkUnlinkedPrivateRepos(files), []);
    assert.deepEqual(PRIVATE_UNLINKED_REPOS, ["github-iac"]);
  });

  it("fails on markdown links and bare URLs to private repos (case-insensitive)", () => {
    const files = {
      "README.md": [
        "See [`github-iac`](https://github.com/melodic-software/github-iac).",
        "File: https://github.com/melodic-software/github-iac/blob/main/index.ts",
      ].join("\n"),
      "CONTRIBUTING.md": "Bare upper: HTTPS://GITHUB.COM/MELODIC-SOFTWARE/GITHUB-IAC#rules\n",
    };
    const errors = checkUnlinkedPrivateRepos(files);
    assert.equal(errors.length, 3);
    assert.deepEqual(
      errors.map((e) => ({ file: e.file, line: e.line })),
      [
        { file: "README.md", line: 1 },
        { file: "README.md", line: 2 },
        { file: "CONTRIBUTING.md", line: 1 },
      ],
    );
    assert.match(errors[0].message, /github-iac/);
  });

  it("keeps a fence open across the other marker and resumes scanning after it closes", () => {
    const link = "https://github.com/melodic-software/github-iac";
    const text = ["~~~", "```", link, "~~~", link].join("\n");
    assert.deepEqual(
      checkUnlinkedPrivateRepos({ "a.md": text }).map((e) => e.line),
      [5],
    );
  });

  it("respects custom privateRepos parameter", () => {
    const errors = checkUnlinkedPrivateRepos(
      { "docs/a.md": "https://github.com/melodic-software/secret-ops" },
      ["secret-ops"],
    );
    assert.equal(errors.length, 1);
    assert.equal(errors[0].file, "docs/a.md");
    assert.equal(errors[0].line, 1);
  });
});

describe("checkReadmeInventory", () => {
  const sampleReadme = [
    "# .github",
    "",
    "## What's here",
    "",
    "- `README.md`, `LICENSE`, `CODE_OF_CONDUCT.md`",
    "- `.github/workflows/` and `.github/scripts/`",
    "- `docs/conventions/ecosystems/*.yaml`",
    "",
    "## Other",
    "",
    "- `ignored-outside-section.md`",
  ].join("\n");

  const sampleTracked = [
    "README.md",
    "LICENSE",
    "CODE_OF_CONDUCT.md",
    ".github/workflows/pr-require-checks.yml",
    ".github/scripts/check-repo-rules.mjs",
    "docs/conventions/ecosystems/bash.yaml",
  ];

  it("passes when every tracked file is covered directly, by directory, or by glob", () => {
    assert.deepEqual(checkReadmeInventory(sampleReadme, sampleTracked), []);
  });

  it("fails when a tracked file is not covered in What's here", () => {
    const tracked = [...sampleTracked, "NEW_FILE.md", "ignored-outside-section.md"];
    assert.deepEqual(checkReadmeInventory(sampleReadme, tracked), [
      "NEW_FILE.md",
      "ignored-outside-section.md",
    ]);
  });

  it("ignores bare root wildcards and prose tokens in What's here", () => {
    const readmeWithProseGlobs = [
      "## What's here",
      "",
      "- `README.md`, denies `.env*`, allows optional `*.local.*` overlays, tracks `@main`",
      "- `docs/conventions/ecosystems/*.yaml`",
    ].join("\n");
    assert.deepEqual(
      checkReadmeInventory(readmeWithProseGlobs, [
        "README.md",
        "docs/conventions/ecosystems/bash.yaml",
        ".env.example",
        "foo.local.yaml",
      ]),
      [".env.example", "foo.local.yaml"],
    );
  });

  it("ignores non-path code tokens and external links", () => {
    const readmeWithNonPathTokens = [
      "## What's here",
      "",
      "- `README.md`, `LICENSE`, `.github/workflows/`, `.github/ISSUE_TEMPLATE/`",
      "- `pr-require-checks.yml`, `config.yml`, `CI Status`, `check-contract`, `check-repo-rules`",
      "- `standards`, `ci-workflows`, `github-iac`, `MD041`, `Closes #`",
      "- `tracker`, `suppressions`, `remotes:`, `lefthook install`, `install`, `MELODIC_HYGIENE_SYSTEM=1`",
      "- `/usr/local/bin`, `~/.local/bin`, `ci-status`, `check-pr-sections`, `check-issue-forms`",
      "- [`components/comment-policy/`](https://github.com/melodic-software/standards/blob/main/components/comment-policy/README.md)",
    ].join("\n");
    const tracked = [
      "README.md",
      "LICENSE",
      ".github/workflows/pr-require-checks.yml",
      ".github/ISSUE_TEMPLATE/config.yml",
    ];
    assert.deepEqual(checkReadmeInventory(readmeWithNonPathTokens, tracked), []);
  });

  it("fails on stale exact paths, dotfiles, directory prefixes, and globs", () => {
    const staleReadme = [
      "## What's here",
      "",
      "- `README.md`, `LICENSE`, `.shellcheckrc`, `.claude/ai-slop.json`, `DELETED.md`",
      "- `old-dir/`, `docs/old/*.yaml`",
    ].join("\n");
    const errors = checkReadmeInventory(staleReadme, ["README.md"]);
    assert.equal(errors.length, 6);
    for (const stale of [
      "LICENSE",
      ".shellcheckrc",
      ".claude/ai-slop.json",
      "DELETED.md",
      "old-dir/",
      "docs/old/*.yaml",
    ]) {
      assert.ok(
        errors.some((msg) => msg.includes(stale)),
        `expected stale error for ${stale}, got ${JSON.stringify(errors)}`,
      );
    }
  });

  it("accepts a bare filename as not stale without letting it cover a nested file", () => {
    const readme = ["## What's here", "", "- `README.md`, `config.yml`"].join("\n");
    assert.deepEqual(checkReadmeInventory(readme, ["README.md", ".github/config.yml"]), [
      ".github/config.yml",
    ]);
  });

  it("reports a repeated stale entry once", () => {
    const readme = ["## What's here", "", "- `README.md`, `gone.md`, `gone.md`"].join("\n");
    assert.deepEqual(checkReadmeInventory(readme, ["README.md"]), [
      "README.md: stale inventory entry matches no tracked file: gone.md. Fix: correct or remove the entry. Not a fix: adding an empty file at that path.",
    ]);
  });

  it("fails when README.md lacks the What's here heading", () => {
    const result = checkReadmeInventory("# .github\n\nNo inventory.\n", ["README.md"]);
    assert.equal(result.length, 1);
    assert.match(result[0], /missing "## What's here"/);
  });
});

describe("checkTrackedTestsExecuted", () => {
  it("passes when every tracked *.test.mjs and *.test.sh is referenced in the workflow", () => {
    const tracked = [
      "README.md",
      ".github/scripts/check-repo-rules.test.mjs",
      ".github/scripts/extra.test.mjs",
      ".github/scripts/helper.test.sh",
    ];
    const workflow = [
      "jobs:",
      "  shellcheck:",
      "    steps:",
      "      - run: bash .github/scripts/helper.test.sh",
      "  check-repo-rules:",
      "    steps:",
      "      - run: node --test .github/scripts/check-repo-rules.test.mjs .github/scripts/extra.test.mjs",
    ].join("\n");
    assert.deepEqual(checkTrackedTestsExecuted(tracked, workflow), []);
  });

  it("fails when a tracked test file is missing or only commented out", () => {
    const tracked = [
      ".github/scripts/check-repo-rules.test.mjs",
      ".github/scripts/helper.test.sh",
      ".github/scripts/extra.test.mjs",
      ".github/scripts/foo.test.mjs",
    ];
    const workflow = [
      "jobs:",
      "  test:",
      "    steps:",
      "      - run: node --test .github/scripts/check-repo-rules.test.mjs",
      "      # - run: bash .github/scripts/helper.test.sh",
      "      - run: node --test .github/scripts/not-foo.test.mjs",
    ].join("\n");
    assert.deepEqual(checkTrackedTestsExecuted(tracked, workflow), [
      ".github/scripts/helper.test.sh",
      ".github/scripts/extra.test.mjs",
      ".github/scripts/foo.test.mjs",
    ]);
  });
});

describe("command line", () => {
  const workflowPath = ".github/workflows/pr-require-checks.yml";
  const ciStatus = [
    "  ci-status:",
    "    needs: []",
    "    steps:",
    "      - with:",
    NEEDS_STATUS_OPTION,
  ];

  function runInRepo(t, files, afterStaging = () => {}) {
    const root = mkdtempSync(path.join(tmpdir(), "check-repo-rules-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = path.join(root, ".github/scripts/check-repo-rules.mjs");
    cpSync(fileURLToPath(new URL("./check-repo-rules.mjs", import.meta.url)), script);
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
    );
    execFileSync("git", ["init", "--quiet"], { cwd: root, env });
    execFileSync("git", ["add", "--all"], { cwd: root, env });
    afterStaging(root);
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], {
      env,
      encoding: "utf8",
    });
    return { status, stdout, stderr };
  }

  it("prints one annotation per violation in rule order and exits 1", (t) => {
    const result = runInRepo(t, {
      [workflowPath]: [
        "jobs:",
        "  lint:",
        "    steps:",
        `      - uses: actions/checkout@${VALID_SHA}`,
        ...ciStatus,
      ].join("\n"),
      "README.md": [
        "https://github.com/melodic-software/github-iac",
        "## What's here",
        "- `README.md`, `.github/`, `gone.md`",
      ].join("\n"),
      ".github/ISSUE_TEMPLATE/rogue.yml": "name: Rogue\n",
      "extra.test.mjs": "",
    });
    assert.deepEqual(result, {
      status: 1,
      stdout: "",
      stderr: [
        `::error file=${workflowPath},line=4::SHA-pinned action "actions/checkout@${VALID_SHA}" must carry a "# vX.Y.Z" tag comment because Dependabot reads the version from that comment (got none). Fix: add the release tag of that commit. Not a fix: a tag of another commit.`,
        `::error file=${workflowPath},line=2::job "lint" is not in ci-status.needs, so CI Status passes when it fails. Fix: add it there. Not a fix: listing it in ADVISORY_JOBS.`,
        "::error file=.github/ISSUE_TEMPLATE/rogue.yml,line=1::issue form is not generated by melodic-software/standards, which owns every issue form. Fix: delete it here, add it to components/issue-body-contract and distribution/sync-manifest.yml there, and let the standards sync deliver it. Not a fix: copying the generated header into it.",
        '::error file=README.md,line=1::must not link to private repository "github-iac" (404s for readers outside the org). Fix: name it without a link. Not a fix: moving the link into a code block, or removing the name from PRIVATE_UNLINKED_REPOS.',
        '::error file=README.md::tracked file not covered by README.md "What\'s here" inventory: extra.test.mjs. Fix: name it there and say what it is for. Not a fix: a glob that covers unrelated files.',
        "::error file=README.md::README.md: stale inventory entry matches no tracked file: gone.md. Fix: correct or remove the entry. Not a fix: adding an empty file at that path.",
        `::error file=${workflowPath}::tracked test file is not executed in ${workflowPath}: extra.test.mjs. Fix: run it in a step there. Not a fix: renaming or deleting the test.`,
        "",
      ].join("\n"),
    });
  });

  it("reports a repository without README.md as one without the inventory", (t) => {
    const { status, stderr } = runInRepo(t, {
      [workflowPath]: ["jobs:", ...ciStatus].join("\n"),
    });
    assert.equal(status, 1);
    assert.match(stderr, /^::error file=README\.md::.*missing "## What's here" section\. Fix: /);
  });

  it("says how to fix a tracked file that is gone from the working tree", (t) => {
    const { status, stderr } = runInRepo(
      t,
      {
        [workflowPath]: ["jobs:", ...ciStatus].join("\n"),
        "README.md": ["## What's here", "- `README.md`, `.github/`"].join("\n"),
      },
      (root) => rmSync(path.join(root, "README.md")),
    );
    assert.equal(status, 1);
    assert.match(stderr, /README\.md.*Fix: .*Not a fix: /);
  });

  it("prints a summary and exits 0 when the repository is clean", (t) => {
    const result = runInRepo(t, {
      [workflowPath]: ["jobs:", ...ciStatus].join("\n"),
      "README.md": ["## What's here", "- `README.md`, `.github/`"].join("\n"),
    });
    assert.deepEqual(result, {
      status: 0,
      stdout:
        "check-repo-rules: 1 workflow/action files, 1 markdown files, and 3 tracked files clean\n",
      stderr: "",
    });
  });
});

describe("list-issue-forms.sh", () => {
  const script = fileURLToPath(new URL("./list-issue-forms.sh", import.meta.url));

  function listForms(t, ...names) {
    const root = mkdtempSync(path.join(tmpdir(), "list-issue-forms-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const name of names) writeFileSync(path.join(root, name), "");
    const { GITHUB_OUTPUT: _, ...env } = process.env;
    const { status, stdout } = spawnSync("bash", [script, "."], {
      cwd: root,
      env,
      encoding: "utf8",
    });
    return { status, stdout };
  }

  it("lists every form and leaves out config.yml", (t) => {
    assert.deepEqual(listForms(t, "bug-report.yml", "config.yml", "task.yaml"), {
      status: 0,
      stdout: "./bug-report.yml ./task.yaml\n",
    });
  });

  it("says to rename a form whose path check-jsonschema would split", (t) => {
    const { status, stdout } = listForms(t, "bug report.yml");
    assert.equal(status, 1);
    assert.match(
      stdout,
      /^::error::.*\.\/bug report\.yml\. Fix: rename the file to its name in .*Not a fix: skipping the file/,
    );
  });

  it("says to restore the forms when there are none", (t) => {
    const { status, stdout } = listForms(t, "config.yml");
    assert.equal(status, 1);
    assert.match(
      stdout,
      /^::error::No issue forms found under \.\/\. Fix: restore every form from .*Not a fix: adding an empty form/,
    );
  });

  it("says to rename config.yaml instead of treating it as a form", (t) => {
    const { status, stdout } = listForms(t, "bug-report.yml", "config.yaml");
    assert.equal(status, 1);
    assert.match(
      stdout,
      /^::error::\.\/config\.yaml is not an issue form.*Fix: rename it to config\.yml.*Not a fix: adding it to the forms/,
    );
  });
});
