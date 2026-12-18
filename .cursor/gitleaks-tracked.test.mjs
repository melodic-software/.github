import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("gitleaks-tracked.sh", import.meta.url));
const skip = spawnSync("gitleaks", ["version"]).error
  ? "gitleaks is not installed"
  : false;

function scan(repo) {
  return spawnSync("bash", [script, "gitleaks.toml"], {
    cwd: repo,
    encoding: "utf8",
  });
}

function git(repo, ...args) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

if (!skip) {
  test("scans tracked files and skips git-ignored ones", (t) => {
    const repo = mkdtempSync(join(tmpdir(), "gitleaks-tracked-"));
    t.after(() => rmSync(repo, { recursive: true, force: true }));
    const leak = `service_api_key = "${randomBytes(24).toString("base64url")}"\n`;
    git(repo, "init", "-q");
    writeFileSync(join(repo, "gitleaks.toml"), "[extend]\nuseDefault = true\n");
    writeFileSync(join(repo, ".gitignore"), "ignored/\n");
    mkdirSync(join(repo, "ignored"));
    writeFileSync(join(repo, "ignored", "leak.txt"), leak);
    git(repo, "add", "gitleaks.toml", ".gitignore");

    const clean = scan(repo);
    assert.equal(
      clean.status,
      0,
      `ignored leak was reported:\n${clean.stderr}`,
    );

    writeFileSync(join(repo, "tracked.txt"), leak);
    git(repo, "add", "tracked.txt");
    const leaked = scan(repo);
    assert.equal(
      leaked.status,
      1,
      `tracked leak was missed:\n${leaked.stderr}`,
    );
  });
}
