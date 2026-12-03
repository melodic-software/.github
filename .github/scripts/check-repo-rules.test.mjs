import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkActionPinComments, checkReadmeInventory } from "./check-repo-rules.mjs";

const VALID_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

describe("checkActionPinComments", () => {
  it("accepts SHA-pinned actions with # vX.Y.Z comments and melodic-software/*@main refs", () => {
    const workflow = [
      "jobs:",
      "  lint:",
      "    steps:",
      `      - uses: actions/checkout@${VALID_SHA} # v7.0.1`,
      "      - uses: melodic-software/ci-workflows/.github/actions/actionlint@main",
      "      - uses: ./local-action",
      "      # uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    ].join("\n");
    assert.deepEqual(checkActionPinComments({ ".github/workflows/ci.yml": workflow }), []);
  });

  it("rejects SHA-pinned actions without a tag comment", () => {
    const workflow = ["steps:", `  - uses: actions/checkout@${VALID_SHA}`].join("\n");
    const errors = checkActionPinComments({ ".github/workflows/ci.yml": workflow });
    assert.equal(errors.length, 1);
    assert.equal(errors[0].file, ".github/workflows/ci.yml");
    assert.equal(errors[0].line, 2);
    assert.match(errors[0].message, /# vX\.Y\.Z/);
  });

  it("rejects short-sha-and-date fallback and major-only comments", () => {
    const workflow = [
      "steps:",
      `  - uses: actions/checkout@${VALID_SHA} # 3d3c42e (2026-01-01)`,
      `  - uses: actions/setup-node@${VALID_SHA} # v7`,
    ].join("\n");
    const errors = checkActionPinComments({ ".github/actions/foo/action.yml": workflow });
    assert.equal(errors.length, 2);
    assert.deepEqual(
      errors.map((e) => e.line),
      [2, 3],
    );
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

  it("passes when every tracked file is covered directly, by directory, or by glob", () => {
    const tracked = [
      "README.md",
      "LICENSE",
      "CODE_OF_CONDUCT.md",
      ".github/workflows/pr-require-checks.yml",
      ".github/scripts/check-repo-rules.mjs",
      "docs/conventions/ecosystems/bash.yaml",
    ];
    assert.deepEqual(checkReadmeInventory(sampleReadme, tracked), []);
  });

  it("fails when a tracked file is not covered in What's here", () => {
    const tracked = ["README.md", "NEW_FILE.md", "ignored-outside-section.md"];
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

  it("fails when README.md lacks the What's here heading", () => {
    const result = checkReadmeInventory("# .github\n\nNo inventory.\n", ["README.md"]);
    assert.equal(result.length, 1);
    assert.match(result[0], /missing "## What's here"/);
  });
});
