import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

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
