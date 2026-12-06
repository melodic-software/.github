#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REQUIRE_CHECKS_WORKFLOW = ".github/workflows/pr-require-checks.yml";
const USES_LINE = /^\s*(?:-\s+)?uses:\s*['"]?([^\s'"#]+)['"]?(?:\s*(#.*))?$/;
const FIRST_PARTY_MAIN = /^melodic-software\/[^@]+@main$/;
const SHA_PIN = /^[^@\s]+@[0-9a-f]{40}$/i;
const SEMVER_TAG_COMMENT = /^#\s*v\d+\.\d+\.\d+(?:\s|$)/;
const BLOCK_SCALAR_HEADER = /:\s*[|>][+-]?\d*(?:\s+#.*)?$/;
const EXTERNAL_MARKDOWN_LINK = /\[`[^`\n]+`\]\(https?:[^)\n]*\)/g;
const PATH_FILE_EXTENSION = /\.(?:md|yml|yaml|json|jsonc|sh|bash|mjs|js|toml|txt)$/;
const TRACKED_TEST_FILE = /\.test\.(?:mjs|sh)$/;
const EXTERNAL_REPO_TOKENS = new Set(["melodic-software/*", "lefthook-remote.yml"]);

export const ADVISORY_JOBS = new Set(["check-pr-sections", "check-issue-forms"]);
export const PRIVATE_UNLINKED_REPOS = ["github-iac"];
export const OPTIONAL_UNTRACKED_PATHS = new Set([
  ".claude/cloud-bootstrap.local.sh",
  "docs/conventions/work-items.local.yaml",
]);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unquoteYamlScalar(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function stripYamlInlineComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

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
          message: `SHA-pinned action "${ref}" must carry a "# vX.Y.Z" tag comment because Dependabot reads the version from that comment (got ${comment ? JSON.stringify(comment) : "none"})`,
        });
      }
    }
  }
  return errors;
}

/**
 * Verify every non-advisory job in `pr-require-checks.yml` is listed in `ci-status.needs`,
 * `ci-status.needs` contains no duplicates or unknown job IDs, and `ci-status` passes
 * `join(needs.*.result, ' ')` in `results:`.
 * @param {string} workflowText
 * @param {Iterable<string>} [advisoryJobs]
 * @returns {Array<{ line: number, message: string }>}
 */
export function checkCiStatusNeeds(workflowText, advisoryJobs = ADVISORY_JOBS) {
  const advisorySet = new Set(advisoryJobs);
  const lines = workflowText.split(/\r?\n/);
  const jobsStartIndex = lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
  if (jobsStartIndex === -1) {
    return [{ line: 1, message: 'workflow is missing top-level "jobs:" block' }];
  }

  const jobs = [];
  let jobIndent = null;
  let blockScalarIndent = null;
  let jobsEndIndex = lines.length;

  for (let i = jobsStartIndex + 1; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const indent = indentOf(rawLine);

    if (blockScalarIndent !== null) {
      if (indent > blockScalarIndent) continue;
      blockScalarIndent = null;
    }
    if (trimmed.startsWith("#")) continue;
    if (indent === 0) {
      jobsEndIndex = i;
      break;
    }

    if (jobIndent === null) {
      jobIndent = indent;
    }
    if (indent === jobIndent) {
      const jobMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(?:#.*)?$/);
      if (jobMatch) {
        if (jobs.length > 0) {
          jobs[jobs.length - 1].endIndex = i;
        }
        jobs.push({ id: jobMatch[1], line: i + 1, startIndex: i, endIndex: jobsEndIndex });
        continue;
      }
    }
    if (BLOCK_SCALAR_HEADER.test(trimmed)) {
      blockScalarIndent = indent;
    }
  }
  if (jobs.length > 0) {
    jobs[jobs.length - 1].endIndex = jobsEndIndex;
  }

  const ciStatusJob = jobs.find((job) => job.id === "ci-status");
  if (!ciStatusJob) {
    return [{ line: jobsStartIndex + 1, message: 'workflow is missing required "ci-status" job' }];
  }

  const needsEntries = [];
  let propIndent = null;
  let resultsLine = null;
  let hasValidResults = false;
  let ciBlockScalarIndent = null;

  for (let i = ciStatusJob.startIndex + 1; i < ciStatusJob.endIndex; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const indent = indentOf(rawLine);

    if (ciBlockScalarIndent !== null) {
      if (indent > ciBlockScalarIndent) continue;
      ciBlockScalarIndent = null;
    }
    if (trimmed.startsWith("#")) continue;

    if (propIndent === null) {
      propIndent = indent;
    }

    if (indent === propIndent && /^needs:\s*/.test(trimmed)) {
      const rest = stripYamlInlineComment(trimmed.replace(/^needs:\s*/, ""));
      if (rest.startsWith("[")) {
        let collected = rest;
        let endIdx = i;
        while (!collected.includes("]") && endIdx + 1 < ciStatusJob.endIndex) {
          endIdx += 1;
          collected += ` ${stripYamlInlineComment(lines[endIdx])}`;
        }
        const inner = collected.slice(1, collected.indexOf("]") === -1 ? undefined : collected.indexOf("]"));
        for (const rawItem of inner.split(",")) {
          const id = unquoteYamlScalar(rawItem);
          if (id) needsEntries.push({ id, line: i + 1 });
        }
        i = endIdx;
      } else if (rest) {
        needsEntries.push({ id: unquoteYamlScalar(rest), line: i + 1 });
      } else {
        for (let j = i + 1; j < ciStatusJob.endIndex; j += 1) {
          const itemLine = lines[j];
          const itemTrimmed = itemLine.trim();
          if (!itemTrimmed || itemTrimmed.startsWith("#")) continue;
          if (indentOf(itemLine) <= propIndent) break;
          const seqMatch = itemTrimmed.match(/^-\s+(.+)$/);
          if (seqMatch) {
            const id = unquoteYamlScalar(stripYamlInlineComment(seqMatch[1]));
            if (id) needsEntries.push({ id, line: j + 1 });
          }
          i = j;
        }
      }
      continue;
    }

    const resultsMatch = trimmed.match(/^results:\s*(.*)$/);
    if (resultsMatch) {
      resultsLine = i + 1;
      let combined = resultsMatch[1];
      if (BLOCK_SCALAR_HEADER.test(trimmed)) {
        for (let j = i + 1; j < ciStatusJob.endIndex; j += 1) {
          const nextLine = lines[j];
          if (nextLine.trim() && indentOf(nextLine) <= indent) break;
          combined += ` ${nextLine.trim()}`;
        }
      }
      if (combined.includes("join(needs.*.result, ' ')")) {
        hasValidResults = true;
      }
    }

    if (BLOCK_SCALAR_HEADER.test(trimmed)) {
      ciBlockScalarIndent = indent;
    }
  }

  const errors = [];
  const jobIds = new Set(jobs.map((job) => job.id));
  const seenNeeds = new Set();

  for (const entry of needsEntries) {
    if (seenNeeds.has(entry.id)) {
      errors.push({
        line: entry.line,
        message: `ci-status.needs contains duplicate job "${entry.id}"`,
      });
      continue;
    }
    seenNeeds.add(entry.id);
    if (!jobIds.has(entry.id) || entry.id === "ci-status") {
      errors.push({
        line: entry.line,
        message: `ci-status.needs references unknown job "${entry.id}"`,
      });
    }
  }

  for (const job of jobs) {
    if (job.id === "ci-status") continue;
    if (!seenNeeds.has(job.id) && !advisorySet.has(job.id)) {
      errors.push({
        line: job.line,
        message: `job "${job.id}" is neither in ci-status.needs nor listed in ADVISORY_JOBS`,
      });
    }
  }

  if (!hasValidResults) {
    errors.push({
      line: resultsLine ?? ciStatusJob.line,
      message: "ci-status job must pass results containing \"join(needs.*.result, ' ')\"",
    });
  }

  return errors;
}

/**
 * Scan Markdown files for links or bare URLs pointing to private org repositories
 * that 404 for external readers.
 * @param {Record<string, string>} markdownFiles Map of repo-relative path to UTF-8 text.
 * @param {string[]} [privateRepos]
 * @returns {Array<{ file: string, line: number, message: string }>}
 */
export function checkUnlinkedPrivateRepos(markdownFiles, privateRepos = PRIVATE_UNLINKED_REPOS) {
  const matchers = privateRepos.map((repo) => ({
    repo,
    pattern: new RegExp(`github\\.com/melodic-software/${escapeRegExp(repo)}(?![A-Za-z0-9_.-])`, "i"),
  }));
  const errors = [];

  for (const [file, text] of Object.entries(markdownFiles)) {
    const lines = text.split(/\r?\n/);
    let fenceChar = null;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (fenceChar === null) {
          fenceChar = marker;
        } else if (fenceChar === marker) {
          fenceChar = null;
        }
        continue;
      }
      if (fenceChar !== null) continue;
      for (const { repo, pattern } of matchers) {
        if (pattern.test(line)) {
          errors.push({
            file,
            line: index + 1,
            message: `must not link to private repository "${repo}" (404s for readers outside the org)`,
          });
        }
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

function isRepoPathToken(token) {
  if (EXTERNAL_REPO_TOKENS.has(token)) return false;
  if (token.startsWith("/") || token.startsWith("~/")) return false;
  if (token.includes("=") || token.includes(":")) return false;
  return (
    token.includes("/") ||
    token.startsWith(".") ||
    PATH_FILE_EXTENSION.test(token) ||
    token === "LICENSE"
  );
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
    const withoutExternalLinks = line.replace(EXTERNAL_MARKDOWN_LINK, "");
    for (const match of withoutExternalLinks.matchAll(/`([^`\n]+)`/g)) {
      const token = match[1].trim();
      if (isInventoryToken(token)) entries.push(token);
    }
  }
  return entries;
}

/**
 * Check that every tracked file is covered by an exact path, directory prefix (`dir/`),
 * or glob entry in README.md's `## What's here` section, and that no path-shaped entry
 * in that section is stale.
 * @param {string} readmeText
 * @param {string[]} trackedFiles
 * @param {Iterable<string>} [optionalUntracked]
 * @returns {string[]}
 */
export function checkReadmeInventory(
  readmeText,
  trackedFiles,
  optionalUntracked = OPTIONAL_UNTRACKED_PATHS,
) {
  const section = extractInventorySection(readmeText);
  if (section === null) {
    return ['README.md: missing "## What\'s here" section'];
  }
  const optionalSet = new Set(optionalUntracked);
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

  const issues = [];
  for (const file of trackedFiles) {
    const covered =
      exact.has(file) ||
      dirs.some((dir) => file.startsWith(dir)) ||
      globs.some((re) => re.test(file));
    if (!covered) {
      issues.push(file);
    }
  }

  const trackedSet = new Set(trackedFiles);
  const seenStale = new Set();
  for (const entry of entries) {
    if (!isRepoPathToken(entry) || optionalSet.has(entry) || seenStale.has(entry)) continue;
    let matchesTracked = false;
    if (entry.includes("*") || entry.includes("?")) {
      const re = globToRegExp(entry);
      matchesTracked = trackedFiles.some((file) => re.test(file));
    } else if (entry.endsWith("/")) {
      matchesTracked = trackedFiles.some((file) => file.startsWith(entry));
    } else if (entry.includes("/") || entry.startsWith(".")) {
      matchesTracked = trackedSet.has(entry);
    } else {
      matchesTracked =
        trackedSet.has(entry) || trackedFiles.some((file) => file.endsWith(`/${entry}`));
    }
    if (!matchesTracked) {
      seenStale.add(entry);
      issues.push(`README.md: stale inventory entry matches no tracked file: ${entry}`);
    }
  }

  return issues;
}

/**
 * Verify every tracked `*.test.mjs` and `*.test.sh` file is referenced on an uncommented
 * line in `pr-require-checks.yml`.
 * @param {string[]} trackedFiles
 * @param {string} workflowText
 * @returns {string[]}
 */
export function checkTrackedTestsExecuted(trackedFiles, workflowText) {
  const activeLines = workflowText
    .split(/\r?\n/)
    .map((line) => stripYamlInlineComment(line))
    .filter(Boolean);

  const missing = [];
  for (const file of trackedFiles) {
    if (!TRACKED_TEST_FILE.test(file)) continue;
    const tokenPattern = new RegExp(`(?:^|[\\s"'])(?:\\./)?${escapeRegExp(file)}(?=$|[\\s"';&|])`);
    if (!activeLines.some((line) => tokenPattern.test(line))) {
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

    const requireChecksText = workflowFiles[REQUIRE_CHECKS_WORKFLOW] ?? "";
    const ciStatusErrors = checkCiStatusNeeds(requireChecksText);

    const markdownPaths = tracked.filter((file) => /\.md$/i.test(file));
    const markdownFiles = {};
    for (const file of markdownPaths) {
      markdownFiles[file] = await readFile(path.join(repoRoot, file), "utf8");
    }
    const privateRepoErrors = checkUnlinkedPrivateRepos(markdownFiles);

    const readmeText = markdownFiles["README.md"] ?? (await readFile(path.join(repoRoot, "README.md"), "utf8"));
    const inventoryIssues = checkReadmeInventory(readmeText, tracked);

    const unexecutedTests = checkTrackedTestsExecuted(tracked, requireChecksText);

    let failed = false;
    for (const err of pinErrors) {
      failed = true;
      process.stderr.write(`::error file=${err.file},line=${err.line}::${err.message}\n`);
    }
    for (const err of ciStatusErrors) {
      failed = true;
      process.stderr.write(
        `::error file=${REQUIRE_CHECKS_WORKFLOW},line=${err.line}::${err.message}\n`,
      );
    }
    for (const err of privateRepoErrors) {
      failed = true;
      process.stderr.write(`::error file=${err.file},line=${err.line}::${err.message}\n`);
    }
    for (const item of inventoryIssues) {
      failed = true;
      if (item.startsWith("README.md:")) {
        process.stderr.write(`::error file=README.md::${item}\n`);
      } else {
        process.stderr.write(
          `::error file=README.md::tracked file not covered by README.md "What's here" inventory: ${item}\n`,
        );
      }
    }
    for (const testFile of unexecutedTests) {
      failed = true;
      process.stderr.write(
        `::error file=${REQUIRE_CHECKS_WORKFLOW}::tracked test file is not executed in ${REQUIRE_CHECKS_WORKFLOW}: ${testFile}\n`,
      );
    }

    if (failed) {
      process.exit(1);
    }
    process.stdout.write(
      `check-repo-rules: ${workflowPaths.length} workflow/action files, ${markdownPaths.length} markdown files, and ${tracked.length} tracked files clean\n`,
    );
  } catch (error) {
    process.stderr.write(`check-repo-rules: ${error.message}\n`);
    process.exit(1);
  }
}
