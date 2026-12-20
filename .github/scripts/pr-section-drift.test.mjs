import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import * as prSectionDrift from "./pr-section-drift.mjs";
import {
  collectDrift,
  DriftError,
  formatList,
  parseSourceControlSections,
  parseTemplateHeadings,
  stripHtmlComments,
} from "./pr-section-drift.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./pr-section-drift.mjs", import.meta.url));

function sourceControl(...names) {
  return [
    "# team layer",
    "subject_pattern: Conventional Commits",
    "pr_body_required_sections:",
    "  # closed list",
    ...names.map((name) => `  - ${name}`),
    "babysit_loop_merge: c3-autonomous",
    "",
  ].join("\n");
}

function template(...names) {
  return [
    "<!--",
    "## Hidden",
    "-->",
    "",
    ...names.flatMap((name) => [`## ${name}`, "", "<!-- Guidance -->", ""]),
  ].join("\n");
}

async function withTempRepo(files, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pr-section-drift-"));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = path.join(dir, relativePath);
      await mkdir(path.dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content, "utf8");
    }
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runCli(repoRoot) {
  return spawnSync(process.execPath, [SCRIPT_PATH, repoRoot], {
    encoding: "utf8",
  });
}

describe("public API surface", () => {
  it("does not export removed upstream-fetch helpers", () => {
    for (const removed of [
      "FetchError",
      "fetchGateSource",
      "parseCallerPin",
      "parseGateSections",
      "sourceOfTruth",
    ]) {
      assert.equal(removed in prSectionDrift, false, `${removed} should be removed`);
    }
  });
});

describe("stripHtmlComments", () => {
  it("drops inline and multiline HTML comments", () => {
    assert.equal(stripHtmlComments("a<!-- inline -->b<!--\n## X\n-->c"), "abc");
  });

  it("leaves markdown without comments untouched", () => {
    assert.equal(stripHtmlComments("## Summary\n\nBody\n"), "## Summary\n\nBody\n");
  });

  it("drops empty and adjacent comments without leaving delimiter fragments", () => {
    assert.equal(stripHtmlComments("<!-- a --><!-- b --><!---->## Summary"), "## Summary");
  });

  it("preserves an unclosed comment opener verbatim", () => {
    assert.equal(stripHtmlComments("## Summary\n<!-- unclosed"), "## Summary\n<!-- unclosed");
  });
});

describe("parseTemplateHeadings", () => {
  it("reads uncommented ## headings in order and ignores other levels and comments", () => {
    const text = [
      "# Title",
      "<!--",
      "## Hidden",
      "-->",
      "",
      "## Alpha  ",
      "",
      "### Subheading",
      "",
      "<!-- What changes. -->",
      "",
      "## Beta",
      "",
    ].join("\n");
    assert.deepEqual(parseTemplateHeadings(text), ["Alpha", "Beta"]);
  });

  it("fails loud with DriftError when no uncommented ## headings exist", () => {
    assert.throws(
      () => parseTemplateHeadings("<!--\n## Commented Only\n-->\n# Title\n", "fixture"),
      (error) => error instanceof DriftError && /no uncommented `## ` headings/.test(error.message),
    );
  });

  it("fails loud with DriftError when a ## heading is repeated", () => {
    assert.throws(
      () => parseTemplateHeadings("## Alpha\n\n## Beta\n\n## Alpha\n", "fixture"),
      (error) =>
        error instanceof DriftError && /repeated `## ` headings: Alpha/.test(error.message),
    );
  });
});

describe("parseSourceControlSections", () => {
  it("reads the block sequence under pr_body_required_sections and stops at the next key", () => {
    assert.deepEqual(parseSourceControlSections(sourceControl("Alpha", "Beta")), ["Alpha", "Beta"]);
  });

  it("reads quoted and unindented items", () => {
    const text = "pr_body_required_sections:\n- \"Alpha\"\n- 'Test plan'\nnext: x\n";
    assert.deepEqual(parseSourceControlSections(text), ["Alpha", "Test plan"]);
  });

  it("fails with DriftError when the key is missing", () => {
    assert.throws(
      () => parseSourceControlSections("other:\n  - Alpha\n"),
      (error) =>
        error instanceof DriftError && /no top-level pr_body_required_sections/.test(error.message),
    );
  });

  it("ignores a nested key of the same name", () => {
    assert.throws(
      () => parseSourceControlSections("other:\n  pr_body_required_sections:\n    - Alpha\n"),
      (error) =>
        error instanceof DriftError && /no top-level pr_body_required_sections/.test(error.message),
    );
  });

  it("fails with DriftError when the list is empty", () => {
    assert.throws(
      () => parseSourceControlSections("pr_body_required_sections:\nnext: x\n"),
      (error) => error instanceof DriftError && /carries no list items/.test(error.message),
    );
  });

  it("fails with DriftError when the key appears twice", () => {
    const text = `${sourceControl("Alpha")}pr_body_required_sections:\n  - Beta\n`;
    assert.throws(
      () => parseSourceControlSections(text),
      (error) => error instanceof DriftError && /appears more than once/.test(error.message),
    );
  });
});

describe("collectDrift", () => {
  const templateHeadings = ["Summary", "Fix", "Verification", "Related"];

  it("returns empty array when source-control sections match template headings in order", () => {
    assert.deepEqual(
      collectDrift(templateHeadings, ["Summary", "Fix", "Verification", "Related"]),
      [],
    );
  });

  it("reports a missing section in source-control.yaml", () => {
    const errors = collectDrift(templateHeadings, ["Summary", "Fix", "Verification"]);
    assert.equal(errors.length, 1);
    assert.match(
      errors[0],
      /^drift: docs\/conventions\/source-control\.yaml pr_body_required_sections \[Summary, Fix, Verification\] != \.github\/PULL_REQUEST_TEMPLATE\.md ## headings \[Summary, Fix, Verification, Related\]$/,
    );
  });

  it("reports an extra section in source-control.yaml", () => {
    const errors = collectDrift(templateHeadings, [
      "Summary",
      "Fix",
      "Verification",
      "Related",
      "Extra",
    ]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\[Summary, Fix, Verification, Related, Extra\]/);
  });

  it("reports reordered sections in source-control.yaml", () => {
    const errors = collectDrift(templateHeadings, ["Summary", "Verification", "Fix", "Related"]);
    assert.equal(errors.length, 1);
    assert.match(
      errors[0],
      /source-control\.yaml pr_body_required_sections \[Summary, Verification, Fix, Related\]/,
    );
  });
});

describe("formatList", () => {
  it("formats lists the way failure messages do", () => {
    assert.equal(formatList(["Alpha", "Beta"]), "[Alpha, Beta]");
    assert.equal(formatList([]), "[]");
  });
});

describe("CLI", () => {
  it("exits 0 when source-control.yaml matches PULL_REQUEST_TEMPLATE.md", async () => {
    await withTempRepo(
      {
        ".github/PULL_REQUEST_TEMPLATE.md": template("Summary", "Fix", "Verification", "Related"),
        "docs/conventions/source-control.yaml": sourceControl(
          "Summary",
          "Fix",
          "Verification",
          "Related",
        ),
      },
      (dir) => {
        const result = runCli(dir);
        assert.equal(result.status, 0, result.stderr);
        assert.match(
          result.stdout,
          /pr-section-drift: docs\/conventions\/source-control\.yaml matches \.github\/PULL_REQUEST_TEMPLATE\.md \[Summary, Fix, Verification, Related\]/,
        );
        assert.equal(result.stderr, "");
      },
    );
  });

  it("exits 1 with ::error annotation on docs/conventions/source-control.yaml when sections drift", async () => {
    await withTempRepo(
      {
        ".github/PULL_REQUEST_TEMPLATE.md": template("Summary", "Fix", "Verification", "Related"),
        "docs/conventions/source-control.yaml": sourceControl(
          "Summary",
          "Verification",
          "Fix",
          "Related",
        ),
      },
      (dir) => {
        const result = runCli(dir);
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          /^::error file=docs\/conventions\/source-control\.yaml::drift: docs\/conventions\/source-control\.yaml pr_body_required_sections \[Summary, Verification, Fix, Related\] != \.github\/PULL_REQUEST_TEMPLATE\.md ## headings \[Summary, Fix, Verification, Related\]/m,
        );
      },
    );
  });

  it("exits 1 when PULL_REQUEST_TEMPLATE.md has zero uncommented headings", async () => {
    await withTempRepo(
      {
        ".github/PULL_REQUEST_TEMPLATE.md": "<!-- ## Hidden -->\n",
        "docs/conventions/source-control.yaml": sourceControl("Summary"),
      },
      (dir) => {
        const result = runCli(dir);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /no uncommented `## ` headings/);
      },
    );
  });

  it("exits 1 when PULL_REQUEST_TEMPLATE.md has duplicate headings", async () => {
    await withTempRepo(
      {
        ".github/PULL_REQUEST_TEMPLATE.md": template("Summary", "Summary"),
        "docs/conventions/source-control.yaml": sourceControl("Summary"),
      },
      (dir) => {
        const result = runCli(dir);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /repeated `## ` headings: Summary/);
      },
    );
  });

  it("exits 1 when a required file is missing", async () => {
    await withTempRepo(
      {
        ".github/PULL_REQUEST_TEMPLATE.md": template("Summary"),
      },
      (dir) => {
        const result = runCli(dir);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /ENOENT/);
      },
    );
  });
});
