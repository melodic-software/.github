import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  parseStandardsRepository,
  parseTemplateHeadings,
  resolveSourceControlSections,
  selectRequiredSections,
  stripHtmlComments,
} from "./pr-section-drift.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./pr-section-drift.mjs", import.meta.url));
const TEMPLATE_PATH = ".github/PULL_REQUEST_TEMPLATE.md";
const SOURCE_CONTROL_PATH = "docs/conventions/source-control.yaml";
const SECTIONS = ["Summary", "Fix", "Verification"];
const OPTIONAL_SECTION = "Related";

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

function runInRepo(t, files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "pr-section-drift-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return spawnSync(process.execPath, [SCRIPT_PATH, root], { encoding: "utf8" });
}

function assertDriftError(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DriftError);
    assert.match(error.message, pattern);
    return true;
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
    assertDriftError(
      () => parseTemplateHeadings("<!--\n## Commented Only\n-->\n# Title\n", "fixture"),
      /no uncommented `## ` headings/,
    );
  });

  it("fails loud with DriftError when a ## heading is repeated", () => {
    assertDriftError(
      () => parseTemplateHeadings("## Alpha\n\n## Beta\n\n## Alpha\n", "fixture"),
      /repeated `## ` headings: Alpha/,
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
    assertDriftError(
      () => parseSourceControlSections("other:\n  - Alpha\n"),
      /no top-level pr_body_required_sections/,
    );
  });

  it("ignores a nested key of the same name", () => {
    assertDriftError(
      () => parseSourceControlSections("other:\n  pr_body_required_sections:\n    - Alpha\n"),
      /no top-level pr_body_required_sections/,
    );
  });

  it("fails with DriftError when the list is empty", () => {
    assertDriftError(
      () => parseSourceControlSections("pr_body_required_sections:\nnext: x\n"),
      /carries no list items/,
    );
  });

  it("fails with DriftError when the key appears twice", () => {
    const text = `${sourceControl("Alpha")}pr_body_required_sections:\n  - Beta\n`;
    assertDriftError(() => parseSourceControlSections(text), /appears more than once/);
  });
});

describe("parseStandardsRepository", () => {
  it("reads an owner/repo slug and strips comments and quotes", () => {
    assert.equal(
      parseStandardsRepository('standards_repository: "melodic-software/standards" # org\n'),
      "melodic-software/standards",
    );
  });

  it("returns null when standards_repository is absent", () => {
    assert.equal(parseStandardsRepository("babysit_loop_merge: c3-autonomous\n"), null);
  });

  it("fails with DriftError on malformed or duplicate standards_repository", () => {
    assertDriftError(
      () => parseStandardsRepository("standards_repository: not-a-slug\n"),
      /must be an owner\/repo slug/,
    );
    assertDriftError(
      () =>
        parseStandardsRepository(
          "standards_repository: melodic-software/standards\nstandards_repository: melodic-software/other\n",
        ),
      /appears more than once/,
    );
  });
});

describe("resolveSourceControlSections", () => {
  it("inherits org defaults when pr_body_required_sections is omitted and standards_repository is set", () => {
    assert.deepEqual(
      resolveSourceControlSections("standards_repository: melodic-software/standards\n"),
      { inherited: true, standardsRepository: "melodic-software/standards" },
    );
  });

  it("prefers local pr_body_required_sections when declared alongside standards_repository", () => {
    const text = `standards_repository: melodic-software/standards\n${sourceControl("Summary")}`;
    assert.deepEqual(resolveSourceControlSections(text), {
      inherited: false,
      sections: ["Summary"],
    });
  });

  it("fails closed when both pr_body_required_sections and standards_repository are absent", () => {
    assertDriftError(
      () => resolveSourceControlSections("babysit_loop_merge: c3-autonomous\n"),
      /no top-level pr_body_required_sections list or standards_repository found/,
    );
  });

  it("fails closed when pr_body_required_sections uses unsupported inline YAML syntax alongside standards_repository", () => {
    const text =
      "standards_repository: melodic-software/standards\npr_body_required_sections: [Summary, Verification]\n";
    assertDriftError(
      () => resolveSourceControlSections(text),
      /no top-level pr_body_required_sections/,
    );
  });
});

describe("selectRequiredSections", () => {
  it("drops the optional section and keeps the required ones in order", () => {
    assert.deepEqual(selectRequiredSections([...SECTIONS, OPTIONAL_SECTION]), SECTIONS);
    assert.deepEqual(selectRequiredSections(SECTIONS), SECTIONS);
  });

  it("keeps an unknown section, so a new upstream section is still drift", () => {
    assert.deepEqual(selectRequiredSections([...SECTIONS, "Extra"]), [...SECTIONS, "Extra"]);
  });
});

describe("collectDrift", () => {
  it("returns empty array when source-control sections match template headings in order", () => {
    assert.deepEqual(collectDrift(SECTIONS, [...SECTIONS]), []);
  });

  it("reports a missing section in source-control.yaml", () => {
    const errors = collectDrift(SECTIONS, ["Summary", "Fix"]);
    assert.equal(errors.length, 1);
    assert.match(
      errors[0],
      /^drift: docs\/conventions\/source-control\.yaml pr_body_required_sections \[Summary, Fix\] != \.github\/PULL_REQUEST_TEMPLATE\.md required ## headings \[Summary, Fix, Verification\]$/,
    );
  });

  it("reports an extra section in source-control.yaml", () => {
    const errors = collectDrift(SECTIONS, [...SECTIONS, "Extra"]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\[Summary, Fix, Verification, Extra\]/);
  });

  it("reports reordered sections in source-control.yaml", () => {
    const errors = collectDrift(SECTIONS, ["Summary", "Verification", "Fix"]);
    assert.equal(errors.length, 1);
    assert.match(
      errors[0],
      /source-control\.yaml pr_body_required_sections \[Summary, Verification, Fix\]/,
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
  it("exits 0 when source-control.yaml matches PULL_REQUEST_TEMPLATE.md", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template(...SECTIONS),
      [SOURCE_CONTROL_PATH]: sourceControl(...SECTIONS),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /pr-section-drift: docs\/conventions\/source-control\.yaml matches \.github\/PULL_REQUEST_TEMPLATE\.md \[Summary, Fix, Verification\]/,
    );
    assert.equal(result.stderr, "");
  });

  it("exits 0 when the template still shows the optional section as a heading", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template(...SECTIONS, OPTIONAL_SECTION),
      [SOURCE_CONTROL_PATH]: sourceControl(...SECTIONS),
    });
    assert.equal(result.status, 0, result.stderr);
  });

  it("exits 1 when source-control.yaml requires the optional section", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template(...SECTIONS, OPTIONAL_SECTION),
      [SOURCE_CONTROL_PATH]: sourceControl(...SECTIONS, OPTIONAL_SECTION),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[Summary, Fix, Verification, Related\] != /);
  });

  it("exits 1 with ::error annotation on docs/conventions/source-control.yaml when sections drift", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template(...SECTIONS),
      [SOURCE_CONTROL_PATH]: sourceControl("Summary", "Verification", "Fix"),
    });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^::error file=docs\/conventions\/source-control\.yaml::drift: docs\/conventions\/source-control\.yaml pr_body_required_sections \[Summary, Verification, Fix\] != \.github\/PULL_REQUEST_TEMPLATE\.md required ## headings \[Summary, Fix, Verification\]/m,
    );
  });

  it("exits 1 when PULL_REQUEST_TEMPLATE.md has zero uncommented headings", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: "<!-- ## Hidden -->\n",
      [SOURCE_CONTROL_PATH]: sourceControl("Summary"),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no uncommented `## ` headings/);
  });

  it("exits 1 when PULL_REQUEST_TEMPLATE.md has duplicate headings", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template("Summary", "Summary"),
      [SOURCE_CONTROL_PATH]: sourceControl("Summary"),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /repeated `## ` headings: Summary/);
  });

  it("exits 0 when source-control.yaml inherits from standards_repository", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template(...SECTIONS, OPTIONAL_SECTION),
      [SOURCE_CONTROL_PATH]: "standards_repository: melodic-software/standards\n",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /pr-section-drift: docs\/conventions\/source-control\.yaml inherits pr_body_required_sections from melodic-software\/standards; \.github\/PULL_REQUEST_TEMPLATE\.md declares \[Summary, Fix, Verification\]/,
    );
    assert.equal(result.stderr, "");
  });

  it("exits 1 when source-control.yaml omits both pr_body_required_sections and standards_repository", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template(...SECTIONS),
      [SOURCE_CONTROL_PATH]: "babysit_loop_merge: c3-autonomous\n",
    });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /no top-level pr_body_required_sections list or standards_repository found/,
    );
  });

  it("exits 1 when a required file is missing", (t) => {
    const result = runInRepo(t, {
      [TEMPLATE_PATH]: template("Summary"),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOENT/);
  });
});
