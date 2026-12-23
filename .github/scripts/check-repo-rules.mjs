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

export const ADVISORY_JOBS = new Set();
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

function validateActionPinLine(file, rawLine, lineNumber) {
  if (rawLine.trimStart().startsWith("#")) return null;
  const match = rawLine.match(USES_LINE);
  if (!match) return null;
  const ref = match[1];
  const comment = (match[2] ?? "").trim();
  if (
    ref.startsWith("./") ||
    ref.startsWith("$/") ||
    ref.startsWith("docker://") ||
    FIRST_PARTY_MAIN.test(ref) ||
    !SHA_PIN.test(ref) ||
    SEMVER_TAG_COMMENT.test(comment)
  ) {
    return null;
  }
  return {
    file,
    line: lineNumber,
    message: `SHA-pinned action "${ref}" must carry a "# vX.Y.Z" tag comment because Dependabot reads the version from that comment (got ${comment ? JSON.stringify(comment) : "none"})`,
  };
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
      const err = validateActionPinLine(file, lines[index], index + 1);
      if (err) errors.push(err);
    }
  }
  return errors;
}

function skipYamlBlockScalar(indent, blockScalarIndent) {
  if (blockScalarIndent === null) return { skipped: false, next: null };
  if (indent > blockScalarIndent) return { skipped: true, next: blockScalarIndent };
  return { skipped: false, next: null };
}

function scanActiveYamlLines(lines, startIndex, endIndex) {
  const active = [];
  let blockScalarIndent = null;
  for (let i = startIndex; i < endIndex; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const indent = indentOf(rawLine);
    const scalarState = skipYamlBlockScalar(indent, blockScalarIndent);
    blockScalarIndent = scalarState.next;
    if (scalarState.skipped || trimmed.startsWith("#")) continue;
    active.push({ index: i, trimmed, indent });
    if (BLOCK_SCALAR_HEADER.test(trimmed)) blockScalarIndent = indent;
  }
  return active;
}

function parseWorkflowJobs(lines, jobsStartIndex) {
  const jobs = [];
  let jobIndent = null;
  let jobsEndIndex = lines.length;

  for (const { index, trimmed, indent } of scanActiveYamlLines(
    lines,
    jobsStartIndex + 1,
    lines.length,
  )) {
    if (indent === 0) {
      jobsEndIndex = index;
      break;
    }
    jobIndent ??= indent;
    if (indent !== jobIndent) continue;
    const jobMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(?:#.*)?$/);
    if (!jobMatch) continue;
    if (jobs.length > 0) jobs[jobs.length - 1].endIndex = index;
    jobs.push({ id: jobMatch[1], line: index + 1, startIndex: index, endIndex: jobsEndIndex });
  }
  if (jobs.length > 0) jobs[jobs.length - 1].endIndex = jobsEndIndex;
  return jobs;
}

function parseFlowNeeds(lines, startIndex, endIndex, rest) {
  let collected = rest;
  let endIdx = startIndex;
  while (!collected.includes("]") && endIdx + 1 < endIndex) {
    endIdx += 1;
    collected += ` ${stripYamlInlineComment(lines[endIdx])}`;
  }
  const closePos = collected.indexOf("]");
  const inner = collected.slice(1, closePos === -1 ? undefined : closePos);
  const entries = [];
  for (const rawItem of inner.split(",")) {
    const id = unquoteYamlScalar(rawItem);
    if (id) entries.push({ id, line: startIndex + 1 });
  }
  return { entries, nextIndex: endIdx };
}

function parseBlockNeeds(lines, startIndex, endIndex, propIndent) {
  const entries = [];
  let nextIndex = startIndex;
  for (let j = startIndex + 1; j < endIndex; j += 1) {
    const itemLine = lines[j];
    const itemTrimmed = itemLine.trim();
    if (!itemTrimmed || itemTrimmed.startsWith("#")) continue;
    if (indentOf(itemLine) <= propIndent) break;
    const seqMatch = itemTrimmed.match(/^-\s+(.+)$/);
    if (seqMatch) {
      const id = unquoteYamlScalar(stripYamlInlineComment(seqMatch[1]));
      if (id) entries.push({ id, line: j + 1 });
    }
    nextIndex = j;
  }
  return { entries, nextIndex };
}

function collectScalarValue(lines, index, endIndex, initial) {
  let combined = initial;
  const rawLine = lines[index];
  if (!BLOCK_SCALAR_HEADER.test(rawLine.trim())) return combined;
  const indent = indentOf(rawLine);
  for (let j = index + 1; j < endIndex; j += 1) {
    const nextLine = lines[j];
    if (nextLine.trim() && indentOf(nextLine) <= indent) break;
    combined += ` ${nextLine.trim()}`;
  }
  return combined;
}

function parseNeedsProperty(lines, index, endIndex, propIndent) {
  const trimmed = lines[index].trim();
  const rest = stripYamlInlineComment(trimmed.replace(/^needs:\s*/, ""));
  if (rest.startsWith("[")) return parseFlowNeeds(lines, index, endIndex, rest);
  if (rest)
    return { entries: [{ id: unquoteYamlScalar(rest), line: index + 1 }], nextIndex: index };
  return parseBlockNeeds(lines, index, endIndex, propIndent);
}

function parseCiStatusBlock(lines, ciStatusJob) {
  const needsEntries = [];
  let propIndent = null;
  let optionsLine = null;
  let options = "";
  let skipUntil = -1;

  for (const { index, trimmed, indent } of scanActiveYamlLines(
    lines,
    ciStatusJob.startIndex + 1,
    ciStatusJob.endIndex,
  )) {
    if (index <= skipUntil) continue;
    propIndent ??= indent;

    if (indent === propIndent && /^needs:\s*/.test(trimmed)) {
      const parsed = parseNeedsProperty(lines, index, ciStatusJob.endIndex, propIndent);
      needsEntries.push(...parsed.entries);
      skipUntil = parsed.nextIndex;
      continue;
    }

    const optionsMatch = trimmed.match(/^options-json:\s*(.*)$/);
    if (optionsMatch) {
      optionsLine = index + 1;
      options = collectScalarValue(lines, index, ciStatusJob.endIndex, optionsMatch[1]);
    }
  }

  return { needsEntries, optionsLine, options };
}

function parseScopeMap(options) {
  const match = options.match(/"scope-map":\s*(\{[^{}]*\})/);
  if (!match) return {};
  try {
    return JSON.parse(match[1]);
  } catch {
    return {};
  }
}

function checkSkipScopes(lines, jobs, scopeMap, optionsLine) {
  const errors = [];
  for (const job of jobs) {
    const condition = scanActiveYamlLines(lines, job.startIndex + 1, job.endIndex).find(
      ({ trimmed }) => /^if:\s/.test(trimmed),
    );
    const gate = condition?.trimmed.match(/'"([\w-]+)":"false"'/)?.[1];
    if (scopeMap[job.id] !== gate) {
      errors.push({
        line: gate ? job.line : optionsLine,
        message: `ci-status scope-map must map job "${job.id}" to the scope that its if: reads (${gate ?? "none"}), got ${scopeMap[job.id] ?? "none"}`,
      });
    }
  }
  return errors;
}

/**
 * Verify every non-advisory job in `pr-require-checks.yml` is listed in `ci-status.needs`,
 * `ci-status.needs` contains no duplicates or unknown job IDs, `ci-status` passes `toJSON(needs)`
 * as `needs-status`, and only a job whose `if:` reads a detection scope may pass when skipped.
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

  const jobs = parseWorkflowJobs(lines, jobsStartIndex);
  const ciStatusJob = jobs.find((job) => job.id === "ci-status");
  if (!ciStatusJob) {
    return [
      {
        line: jobsStartIndex + 1,
        message: 'workflow is missing required "ci-status" job',
      },
    ];
  }

  const { needsEntries, optionsLine, options } = parseCiStatusBlock(lines, ciStatusJob);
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
    if (job.id !== "ci-status" && !seenNeeds.has(job.id) && !advisorySet.has(job.id)) {
      errors.push({
        line: job.line,
        message: `job "${job.id}" is neither in ci-status.needs nor listed in ADVISORY_JOBS`,
      });
    }
  }

  const reportLine = optionsLine ?? ciStatusJob.line;
  if (!/"needs-status":\s*\$\{\{ toJSON\(needs\) \}\}/.test(options)) {
    errors.push({
      line: reportLine,
      message: "ci-status options-json must pass toJSON(needs) as needs-status",
    });
  }
  if (options.includes("treat-skipped-as")) {
    errors.push({
      line: reportLine,
      message: "ci-status options-json must not set treat-skipped-as; map the job's scope instead",
    });
  }
  errors.push(...checkSkipScopes(lines, jobs, parseScopeMap(options), reportLine));

  return errors;
}

function nextFenceState(fenceChar, line) {
  const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
  if (!fenceMatch) return { changed: false, fenceChar };
  const marker = fenceMatch[1][0];
  if (fenceChar === null) return { changed: true, fenceChar: marker };
  if (fenceChar === marker) return { changed: true, fenceChar: null };
  return { changed: true, fenceChar };
}

function scanMarkdownForPrivateRepos(file, text, matchers) {
  const errors = [];
  const lines = text.split(/\r?\n/);
  let fenceChar = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = nextFenceState(fenceChar, line);
    fenceChar = fence.fenceChar;
    if (fence.changed || fenceChar !== null) continue;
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
    pattern: new RegExp(
      `github\\.com/melodic-software/${escapeRegExp(repo)}(?![A-Za-z0-9_.-])`,
      "i",
    ),
  }));
  const errors = [];
  for (const [file, text] of Object.entries(markdownFiles)) {
    errors.push(...scanMarkdownForPrivateRepos(file, text, matchers));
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

function entryMatchesTracked(entry, trackedFiles, trackedSet) {
  if (entry.includes("*") || entry.includes("?")) {
    const re = globToRegExp(entry);
    return trackedFiles.some((file) => re.test(file));
  }
  if (entry.endsWith("/")) {
    return trackedFiles.some((file) => file.startsWith(entry));
  }
  if (entry.includes("/") || entry.startsWith(".")) {
    return trackedSet.has(entry);
  }
  return trackedSet.has(entry) || trackedFiles.some((file) => file.endsWith(`/${entry}`));
}

function classifyInventoryEntries(entries) {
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
  return { exact, dirs, globs };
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
  const { exact, dirs, globs } = classifyInventoryEntries(entries);

  const issues = [];
  for (const file of trackedFiles) {
    const covered =
      exact.has(file) ||
      dirs.some((dir) => file.startsWith(dir)) ||
      globs.some((re) => re.test(file));
    if (!covered) issues.push(file);
  }

  const trackedSet = new Set(trackedFiles);
  const seenStale = new Set();
  for (const entry of entries) {
    if (!isRepoPathToken(entry) || optionalSet.has(entry) || seenStale.has(entry)) continue;
    if (!entryMatchesTracked(entry, trackedFiles, trackedSet)) {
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

    const readmeText =
      markdownFiles["README.md"] ?? (await readFile(path.join(repoRoot, "README.md"), "utf8"));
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
