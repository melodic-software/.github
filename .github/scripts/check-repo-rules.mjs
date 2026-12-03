#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const USES_LINE = /^\s*(?:-\s+)?uses:\s*['"]?([^\s'"#]+)['"]?(?:\s*(#.*))?$/;
const FIRST_PARTY_MAIN = /^melodic-software\/[^@]+@main$/;
const SHA_PIN = /^[^@\s]+@[0-9a-f]{40}$/i;
const SEMVER_TAG_COMMENT = /^#\s*v\d+\.\d+\.\d+(?:\s|$)/;

/**
 * Verify every 40-hex SHA-pinned `uses:` entry under `.github/workflows/` or `.github/actions/`
 * carries a `# vX.Y.Z` tag comment. First-party `melodic-software/*@main` refs are exempt.
 * @param {Record<string, string>} workflowFiles Map of repo-relative path to UTF-8 text.
 * @returns {Array<{ file: string, line: number, message: string }>}
 */
export function checkActionPinComments(workflowFiles) {
  const errors = [];
  for (const [file, text] of Object.entries(workflowFiles)) {
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const rawLine = lines[index];
      if (rawLine.trimStart().startsWith("#")) continue;
      const match = rawLine.match(USES_LINE);
      if (!match) continue;
      const ref = match[1];
      const comment = (match[2] ?? "").trim();
      if (ref.startsWith("./") || ref.startsWith("$/") || ref.startsWith("docker://")) continue;
      if (FIRST_PARTY_MAIN.test(ref)) continue;
      if (!SHA_PIN.test(ref)) continue;
      if (!SEMVER_TAG_COMMENT.test(comment)) {
        errors.push({
          file,
          line: index + 1,
          message: `SHA-pinned action "${ref}" must carry a "# vX.Y.Z" tag comment (got ${comment ? JSON.stringify(comment) : "none"})`,
        });
      }
    }
  }
  return errors;
}

function globToRegExp(pattern) {
  let regex = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        regex += ".*";
        i += 1;
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  regex += "$";
  return new RegExp(regex);
}

/**
 * Extract the `## What's here` section body from README.md.
 * @param {string} readmeText
 * @returns {string | null}
 */
export function extractInventorySection(readmeText) {
  const lines = readmeText.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => /^##\s+What's here\s*$/.test(line));
  if (startIndex === -1) return null;
  const section = [];
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    section.push(lines[i]);
  }
  return section.join("\n");
}

function isInventoryToken(token) {
  if (!token || /\s/.test(token)) return false;
  if (token.startsWith("#") || token.startsWith("@") || token.startsWith("-")) return false;
  if ((token.includes("*") || token.includes("?")) && !token.includes("/")) return false;
  return true;
}

/**
 * Parse inline backticked path/directory/glob entries from a Markdown section.
 * @param {string} sectionText
 * @returns {string[]}
 */
export function parseInventoryEntries(sectionText) {
  const entries = [];
  let inFence = false;
  for (const line of sectionText.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const token = match[1].trim();
      if (isInventoryToken(token)) entries.push(token);
    }
  }
  return entries;
}

/**
 * Check that every tracked file is covered by an exact path, directory prefix (`dir/`),
 * or glob entry in README.md's `## What's here` section.
 * @param {string} readmeText
 * @param {string[]} trackedFiles
 * @returns {string[]}
 */
export function checkReadmeInventory(readmeText, trackedFiles) {
  const section = extractInventorySection(readmeText);
  if (section === null) {
    return ['README.md: missing "## What\'s here" section'];
  }
  const entries = parseInventoryEntries(section);
  const exact = new Set();
  const dirs = [];
  const globs = [];
  for (const entry of entries) {
    if (entry.includes("*") || entry.includes("?")) {
      globs.push(globToRegExp(entry));
    } else if (entry.endsWith("/")) {
      dirs.push(entry);
    } else {
      exact.add(entry);
    }
  }

  const missing = [];
  for (const file of trackedFiles) {
    const covered =
      exact.has(file) ||
      dirs.some((dir) => file.startsWith(dir)) ||
      globs.some((re) => re.test(file));
    if (!covered) {
      missing.push(file);
    }
  }
  return missing;
}

function listTrackedFiles(repoRoot) {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
  try {
    const tracked = listTrackedFiles(repoRoot);
    const workflowPaths = tracked.filter(
      (file) =>
        (file.startsWith(".github/workflows/") || file.startsWith(".github/actions/")) &&
        /\.ya?ml$/.test(file),
    );
    const workflowFiles = {};
    for (const file of workflowPaths) {
      workflowFiles[file] = await readFile(path.join(repoRoot, file), "utf8");
    }
    const pinErrors = checkActionPinComments(workflowFiles);

    const readmeText = await readFile(path.join(repoRoot, "README.md"), "utf8");
    const uncoveredFiles = checkReadmeInventory(readmeText, tracked);

    let failed = false;
    for (const err of pinErrors) {
      failed = true;
      process.stderr.write(`::error file=${err.file},line=${err.line}::${err.message}\n`);
    }
    for (const item of uncoveredFiles) {
      failed = true;
      if (item.startsWith("README.md:")) {
        process.stderr.write(`::error file=README.md::${item}\n`);
      } else {
        process.stderr.write(
          `::error file=README.md::tracked file not covered by README.md "What's here" inventory: ${item}\n`,
        );
      }
    }

    if (failed) {
      process.exit(1);
    }
    process.stdout.write(
      `check-repo-rules: ${workflowPaths.length} workflow/action files and ${tracked.length} tracked files clean\n`,
    );
  } catch (error) {
    process.stderr.write(`check-repo-rules: ${error.message}\n`);
    process.exit(1);
  }
}
