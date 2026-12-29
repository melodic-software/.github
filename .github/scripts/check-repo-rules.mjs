#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REQUIRE_CHECKS_WORKFLOW = ".github/workflows/pr-require-checks.yml";
const CI_WORKFLOW = ".github/workflows/_ci.yml";
const SOURCE_CONTROL_CONFIG = "docs/conventions/source-control.yaml";
const BLOCK_SCALAR_HEADER = /:\s*[|>][+-]?\d*(?:\s+#.*)?$/;
const EXTERNAL_MARKDOWN_LINK = /\[`[^`\n]+`\]\(https?:[^)\n]*\)/g;
const PATH_FILE_EXTENSION = /\.(?:md|yml|yaml|json|jsonc|sh|bash|mjs|js|toml|txt)$/;
const TRACKED_TEST_FILE = /\.test\.(?:mjs|sh)$/;
const ISSUE_FORMS_DIR = ".github/ISSUE_TEMPLATE/";
const ISSUE_CHOOSER_CONFIG = `${ISSUE_FORMS_DIR}config.yml`;
const MISNAMED_CHOOSER_CONFIG = `${ISSUE_FORMS_DIR}config.yaml`;
const GENERATED_BY_STANDARDS = /^# DO NOT EDIT: generated from melodic-software\/standards\b/;
const NEEDS_JSON_EXPRESSION = /\$\{\{\s*needs\.ci\.outputs\.jobs\s*\|\|\s*toJSON\(needs\)\s*\}\}/g;
const NEEDS_JSON_SENTINEL = "__TOJSON_NEEDS__";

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

function scanActiveYamlLines(lines, startIndex, endIndex) {
  const active = [];
  let blockScalarIndent = null;
  for (let i = startIndex; i < endIndex; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const indent = indentOf(rawLine);
    if (blockScalarIndent !== null && indent > blockScalarIndent) continue;
    blockScalarIndent = null;
    if (trimmed.startsWith("#")) continue;
    active.push({ index: i, trimmed, indent });
    if (BLOCK_SCALAR_HEADER.test(trimmed)) blockScalarIndent = indent;
  }
  return active;
}

function parseWorkflowJobs(lines, jobsStartIndex) {
  const jobs = [];
  let jobIndent = null;

  for (const { index, trimmed, indent } of scanActiveYamlLines(
    lines,
    jobsStartIndex + 1,
    lines.length,
  )) {
    if (indent === 0) {
      if (jobs.length > 0) jobs.at(-1).endIndex = index;
      break;
    }
    jobIndent ??= indent;
    if (indent !== jobIndent) continue;
    const jobMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(?:#.*)?$/);
    if (!jobMatch) continue;
    if (jobs.length > 0) jobs.at(-1).endIndex = index;
    jobs.push({
      id: jobMatch[1],
      line: index + 1,
      startIndex: index,
      endIndex: lines.length,
    });
  }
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

function collectYamlScalar(lines, index, endIndex, rawValue) {
  const rawLine = lines[index];
  if (!BLOCK_SCALAR_HEADER.test(rawLine.trim())) {
    return unquoteYamlScalar(stripYamlInlineComment(rawValue));
  }
  const indent = indentOf(rawLine);
  const blockLines = [];
  for (let j = index + 1; j < endIndex; j += 1) {
    const nextLine = lines[j];
    if (nextLine.trim() && indentOf(nextLine) <= indent) break;
    blockLines.push(nextLine.trim());
  }
  return blockLines.join("\n").trim();
}

function parseNeedsProperty(lines, index, endIndex, propIndent) {
  const trimmed = lines[index].trim();
  const rest = stripYamlInlineComment(trimmed.replace(/^needs:\s*/, ""));
  if (rest.startsWith("[")) return parseFlowNeeds(lines, index, endIndex, rest);
  if (rest) {
    return {
      entries: [{ id: unquoteYamlScalar(rest), line: index + 1 }],
      nextIndex: index,
    };
  }
  return parseBlockNeeds(lines, index, endIndex, propIndent);
}

function parseCiStatusBlock(lines, ciStatusJob) {
  const needsEntries = [];
  let propIndent = null;
  let optionsLine = null;
  let optionsRaw = null;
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
      optionsRaw = collectYamlScalar(lines, index, ciStatusJob.endIndex, optionsMatch[1]);
    }
  }

  return { needsEntries, optionsLine, optionsRaw };
}

function parseReportOptions(optionsRaw) {
  if (!optionsRaw) return { status: "missing" };
  const sanitized = optionsRaw.replace(NEEDS_JSON_EXPRESSION, JSON.stringify(NEEDS_JSON_SENTINEL));
  try {
    const parsed = JSON.parse(sanitized);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { status: "invalid", error: "expected a JSON object" };
    }
    return { status: "ok", value: parsed };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid",
      error: rawMessage.replace(/\s+/g, " ").trim(),
    };
  }
}

function checkSkipScopes(ciWorkflowText, scopeMap, optionsLine) {
  const lines = ciWorkflowText.split(/\r?\n/);
  const jobsStartIndex = findJobsBlock(lines);
  const jobs = jobsStartIndex === -1 ? [] : parseWorkflowJobs(lines, jobsStartIndex);
  const errors = [];
  for (const job of jobs) {
    const condition = scanActiveYamlLines(lines, job.startIndex + 1, job.endIndex).find(
      ({ trimmed }) => /^if:\s/.test(trimmed),
    );
    const gate = condition?.trimmed.match(/'"([\w-]+)":"false"'/)?.[1];
    if (scopeMap[job.id] !== gate) {
      errors.push({
        ...(gate ? { file: CI_WORKFLOW, line: job.line } : { line: optionsLine }),
        message: `ci-status scope-map must map job "${job.id}" to the scope that its if: reads (${gate ?? "none"}), got ${scopeMap[job.id] ?? "none"}. Fix: make the scope-map entry name that scope, or remove the entry when it is none. Not a fix: removing the job's if: or its needs entry.`,
      });
    }
  }
  return errors;
}

function validateNeedsList(jobs, needsEntries) {
  const errors = [];
  const jobIds = new Set(jobs.map((job) => job.id));
  const seenNeeds = new Set();

  for (const entry of needsEntries) {
    if (seenNeeds.has(entry.id)) {
      errors.push({
        line: entry.line,
        message: `ci-status.needs contains duplicate job "${entry.id}". Fix: keep one entry. Not a fix: removing both.`,
      });
      continue;
    }
    seenNeeds.add(entry.id);
    if (!jobIds.has(entry.id) || entry.id === "ci-status") {
      errors.push({
        line: entry.line,
        message: `ci-status.needs references unknown job "${entry.id}". Fix: correct the job id, or remove the entry when the job is gone. Not a fix: adding an empty job with that id.`,
      });
    }
  }

  for (const job of jobs) {
    if (job.id !== "ci-status" && !seenNeeds.has(job.id)) {
      errors.push({
        line: job.line,
        message: `job "${job.id}" is not in ci-status.needs, so CI Status passes when it fails. Fix: add it there. Not a fix: leaving it unaggregated.`,
      });
    }
  }
  return errors;
}

function validateReportOptions(parsedResult, reportLine) {
  if (parsedResult.status === "invalid") {
    return {
      errors: [
        {
          line: reportLine,
          message: `ci-status options-json is not valid JSON (${parsedResult.error}). Fix: correct the JSON syntax in options-json. Not a fix: replacing options-json with a raw string.`,
        },
      ],
      scopeMap: null,
    };
  }
  const parsedOptions = parsedResult.status === "ok" ? parsedResult.value : null;
  const errors = [];
  if (!parsedOptions || parsedOptions["needs-status"] !== NEEDS_JSON_SENTINEL) {
    errors.push({
      line: reportLine,
      message:
        "ci-status options-json must pass needs.ci.outputs.jobs || toJSON(needs) as needs-status. Fix: set it so. Not a fix: listing the results by hand.",
    });
  }
  if (parsedOptions && Object.hasOwn(parsedOptions, "treat-skipped-as")) {
    errors.push({
      line: reportLine,
      message:
        "ci-status options-json must not set treat-skipped-as. Fix: remove it and map the scope of each job that may skip in scope-map. Not a fix: another value.",
    });
  }
  const rawScopeMap = parsedOptions?.["scope-map"];
  const scopeMap =
    rawScopeMap && typeof rawScopeMap === "object" && !Array.isArray(rawScopeMap)
      ? rawScopeMap
      : {};
  return { errors, scopeMap };
}

function findJobsBlock(lines) {
  return lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
}

export function checkCiStatusNeeds(workflowText, ciWorkflowText = "") {
  const lines = workflowText.split(/\r?\n/);
  const jobsStartIndex = findJobsBlock(lines);
  if (jobsStartIndex === -1) {
    return [
      {
        line: 1,
        message:
          'workflow is missing top-level "jobs:" block. Fix: restore the jobs. Not a fix: renaming the workflow.',
      },
    ];
  }

  const jobs = parseWorkflowJobs(lines, jobsStartIndex);
  const ciStatusJob = jobs.find((job) => job.id === "ci-status");
  if (!ciStatusJob) {
    return [
      {
        line: jobsStartIndex + 1,
        message:
          'workflow is missing required "ci-status" job. Fix: restore it with every other job in its needs. Not a fix: requiring another job instead.',
      },
    ];
  }

  const { needsEntries, optionsLine, optionsRaw } = parseCiStatusBlock(lines, ciStatusJob);
  const reportLine = optionsLine ?? ciStatusJob.line;
  const parsedResult = parseReportOptions(optionsRaw);
  const { errors: optionErrors, scopeMap } = validateReportOptions(parsedResult, reportLine);

  return [
    ...validateNeedsList(jobs, needsEntries),
    ...optionErrors,
    ...(scopeMap === null ? [] : checkSkipScopes(ciWorkflowText, scopeMap, reportLine)),
  ];
}

function nextFenceChar(fenceChar, marker) {
  if (fenceChar === null) return marker;
  return fenceChar === marker ? null : fenceChar;
}

export function derivePrivateUnlinkedRepos(sourceControlYamlText, extraRepos = []) {
  const derived = [];
  if (sourceControlYamlText) {
    for (const rawLine of sourceControlYamlText.split(/\r?\n/)) {
      const match = rawLine.match(/^\s*org_settings_repo:\s*(.+)$/);
      if (!match) continue;
      const slug = unquoteYamlScalar(stripYamlInlineComment(match[1]));
      const repoName = slug.includes("/") ? slug.split("/").at(-1) : slug;
      if (repoName) derived.push(repoName);
    }
  }
  for (const extra of extraRepos) {
    const trimmed = extra.trim();
    if (trimmed) derived.push(trimmed);
  }
  return [...new Set(derived)];
}

function scanMarkdownForPrivateRepos(file, text, matchers) {
  const errors = [];
  const lines = text.split(/\r?\n/);
  let fenceChar = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1][0];
    if (marker) {
      fenceChar = nextFenceChar(fenceChar, marker);
      continue;
    }
    if (fenceChar !== null) continue;
    for (const { repo, pattern } of matchers) {
      if (pattern.test(line)) {
        errors.push({
          file,
          line: index + 1,
          message: `must not link to private repository "${repo}" (404s for readers outside the org). Fix: name it without a link. Not a fix: moving the link into a code block, or removing org_settings_repo from ${SOURCE_CONTROL_CONFIG}.`,
        });
      }
    }
  }
  return errors;
}

function issueTemplateProblem(file, text) {
  if (!file.startsWith(ISSUE_FORMS_DIR) || file === ISSUE_CHOOSER_CONFIG) return null;
  if (file === MISNAMED_CHOOSER_CONFIG) {
    return "the template chooser config must be named config.yml. Fix: rename this file to config.yml; if config.yml exists too, move the settings you need there and delete this file. Not a fix: adding it to the forms in melodic-software/standards, or copying the generated header of a form into it.";
  }
  if (GENERATED_BY_STANDARDS.test(text)) return null;
  return "issue form is not generated by melodic-software/standards, which owns every issue form. Fix: delete it here, add it to components/issue-body-contract and distribution/sync-manifest.yml there, and let the standards sync deliver it. Not a fix: copying the generated header into it.";
}

export function checkIssueFormSource(files) {
  return Object.entries(files)
    .map(([file, text]) => ({
      file,
      line: 1,
      message: issueTemplateProblem(file, text),
    }))
    .filter(({ message }) => message !== null);
}

export function checkUnlinkedPrivateRepos(markdownFiles, privateRepos) {
  if (!Array.isArray(privateRepos) || privateRepos.length === 0) {
    return [
      {
        file: SOURCE_CONTROL_CONFIG,
        line: 1,
        message: `no private unlinked repositories derived from ${SOURCE_CONTROL_CONFIG} (expected org_settings_repo) or PRIVATE_UNLINKED_REPOS. Fix: declare org_settings_repo in ${SOURCE_CONTROL_CONFIG}. Not a fix: skipping this check.`,
      },
    ];
  }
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

function isGlobPattern(text) {
  return text.includes("*") || text.includes("?");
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
      regex += escapeRegExp(ch);
    }
  }
  regex += "$";
  return new RegExp(regex);
}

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
  if (isGlobPattern(token) && !token.includes("/")) return false;
  return true;
}

function isRepoPathToken(token) {
  if (token.startsWith("/") || token.startsWith("~/")) return false;
  if (token.includes("=") || token.includes(":")) return false;
  return (
    token.includes("/") ||
    token.startsWith(".") ||
    PATH_FILE_EXTENSION.test(token) ||
    token === "LICENSE"
  );
}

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

function inventoryMatcher(entry) {
  if (isGlobPattern(entry)) {
    const re = globToRegExp(entry);
    return (file) => re.test(file);
  }
  if (entry.endsWith("/")) return (file) => file.startsWith(entry);
  return (file) => file === entry;
}

function isStaleEntry(entry, trackedFiles) {
  if (trackedFiles.some(inventoryMatcher(entry))) return false;
  const isBareName = !entry.includes("/") && !entry.startsWith(".");
  return !(isBareName && trackedFiles.some((file) => file.endsWith(`/${entry}`)));
}

export function checkReadmeInventory(readmeText, trackedFiles) {
  const section = extractInventorySection(readmeText);
  if (section === null) {
    return [
      'README.md: missing "## What\'s here" section. Fix: restore it with an entry for every tracked file. Not a fix: renaming it.',
    ];
  }
  const entries = parseInventoryEntries(section);
  const matchers = entries.map(inventoryMatcher);

  const issues = trackedFiles.filter((file) => !matchers.some((matches) => matches(file)));
  for (const entry of new Set(entries)) {
    if (!isRepoPathToken(entry)) continue;
    if (isStaleEntry(entry, trackedFiles)) {
      issues.push(
        `README.md: stale inventory entry matches no tracked file: ${entry}. Fix: if the file was renamed or deleted by mistake, restore it; otherwise correct or remove the entry. Not a fix: adding an empty file at that path.`,
      );
    }
  }

  return issues;
}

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

async function readTextFiles(repoRoot, files) {
  const texts = {};
  for (const file of files) {
    texts[file] = await readFile(path.join(repoRoot, file), "utf8");
  }
  return texts;
}

async function readOptionalFile(repoRoot, relativePath) {
  try {
    return await readFile(path.join(repoRoot, relativePath), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
  try {
    const tracked = listTrackedFiles(repoRoot);
    const readTracked = (file) => (tracked.includes(file) ? readOptionalFile(repoRoot, file) : "");
    const requireChecksText = await readTracked(REQUIRE_CHECKS_WORKFLOW);
    const ciWorkflowText = await readTracked(CI_WORKFLOW);
    const ciStatusErrors = checkCiStatusNeeds(requireChecksText, ciWorkflowText);

    const sourceControlText = await readOptionalFile(repoRoot, SOURCE_CONTROL_CONFIG);
    const envPrivateRepos = (process.env.PRIVATE_UNLINKED_REPOS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const privateRepos = derivePrivateUnlinkedRepos(sourceControlText, envPrivateRepos);

    const markdownPaths = tracked.filter((file) => /\.md$/i.test(file));
    const markdownFiles = await readTextFiles(repoRoot, markdownPaths);
    const privateRepoErrors = checkUnlinkedPrivateRepos(markdownFiles, privateRepos);

    const inventoryIssues = checkReadmeInventory(markdownFiles["README.md"] ?? "", tracked);

    const issueForms = tracked.filter((file) => file.startsWith(ISSUE_FORMS_DIR));
    const issueFormErrors = checkIssueFormSource(await readTextFiles(repoRoot, issueForms));

    const unexecutedTests = checkTrackedTestsExecuted(tracked, ciWorkflowText);

    const annotations = [
      ...ciStatusErrors.map((err) => ({
        file: REQUIRE_CHECKS_WORKFLOW,
        ...err,
      })),
      ...issueFormErrors,
      ...privateRepoErrors,
      ...inventoryIssues.map((item) => ({
        file: "README.md",
        message: item.startsWith("README.md:")
          ? item
          : `tracked file not covered by README.md "What's here" inventory: ${item}. Fix: name it there and say what it is for. Not a fix: a glob that covers unrelated files.`,
      })),
      ...unexecutedTests.map((testFile) => ({
        file: CI_WORKFLOW,
        message: `tracked test file is not executed in ${CI_WORKFLOW}: ${testFile}. Fix: run it in a step there. Not a fix: renaming or deleting the test.`,
      })),
    ];
    for (const { file, line, message } of annotations) {
      const position = line === undefined ? "" : `,line=${line}`;
      const escaped = message
        .replaceAll("%", "%25")
        .replaceAll("\r", "%0D")
        .replaceAll("\n", "%0A");
      process.stderr.write(`::error file=${file}${position}::${escaped}\n`);
    }

    if (annotations.length > 0) {
      process.exit(1);
    }
    process.stdout.write(
      `check-repo-rules: ${markdownPaths.length} markdown files and ${tracked.length} tracked files clean\n`,
    );
  } catch (error) {
    process.stderr.write(
      `check-repo-rules could not read the tracked files: ${error.message}. Fix: restore the file that the error names, or stage its deletion. Not a fix: skipping this check.\n`,
    );
    process.exit(1);
  }
}
