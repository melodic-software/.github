#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const TEMPLATE_PATH = ".github/PULL_REQUEST_TEMPLATE.md";
const SOURCE_CONTROL_PATH = "docs/conventions/source-control.yaml";
const SOURCE_CONTROL_HEADING = "pr_body_required_sections";
const OPTIONAL_TEMPLATE_SECTIONS = new Set(["Related"]);
const CONTRACT_FOOTER =
  "The synced .github/PULL_REQUEST_TEMPLATE.md comes from melodic-software/standards " +
  "components/pr-convention-policy/policy.json. " +
  "Update docs/conventions/source-control.yaml to match, or change the contract upstream.";

export class DriftError extends Error {
  name = "DriftError";
}

export function stripHtmlComments(markdownText) {
  let result = "";
  let cursor = 0;
  while (cursor < markdownText.length) {
    const start = markdownText.indexOf("<!--", cursor);
    if (start === -1) {
      result += markdownText.slice(cursor);
      break;
    }
    result += markdownText.slice(cursor, start);
    const end = markdownText.indexOf("-->", start + 4);
    if (end === -1) {
      result += markdownText.slice(start);
      break;
    }
    cursor = end + 3;
  }
  return result;
}

export function parseTemplateHeadings(markdownText, location = TEMPLATE_PATH) {
  const headings = [...stripHtmlComments(markdownText).matchAll(/^## (.+)$/gm)]
    .map((match) => match[1].trim())
    .filter(Boolean);
  if (headings.length === 0) {
    throw new DriftError(`${location}: no uncommented \`## \` headings found`);
  }
  const duplicates = headings.filter((name, index) => headings.indexOf(name) !== index);
  if (duplicates.length > 0) {
    throw new DriftError(
      `${location}: repeated \`## \` headings: ${[...new Set(duplicates)].join(", ")}`,
    );
  }
  return headings;
}

export function parseSourceControlSections(yamlText, location = SOURCE_CONTROL_PATH) {
  const lines = yamlText.split(/\r?\n/);
  const keyRe = new RegExp(`^${SOURCE_CONTROL_HEADING}:\\s*(#.*)?$`);
  const starts = lines.flatMap((line, index) => (keyRe.test(line) ? [index] : []));
  if (starts.length === 0) {
    throw new DriftError(`${location}: no top-level ${SOURCE_CONTROL_HEADING} list found`);
  }
  if (starts.length > 1) {
    throw new DriftError(`${location}: ${SOURCE_CONTROL_HEADING} appears more than once`);
  }
  const names = [];
  for (const line of lines.slice(starts[0] + 1)) {
    if (line.trim() === "" || /^\s*#/.test(line)) {
      continue;
    }
    if (!/^\s/.test(line) && !line.startsWith("- ")) {
      break;
    }
    const item = line.match(/^\s*- (.+?)\s*$/);
    if (item) {
      names.push(item[1].replace(/^(["'])(.*)\1$/, "$2"));
    }
  }
  if (names.length === 0) {
    throw new DriftError(`${location}: ${SOURCE_CONTROL_HEADING} carries no list items`);
  }
  return names;
}

export function formatList(names) {
  return `[${names.join(", ")}]`;
}

export function selectRequiredSections(templateHeadings) {
  return templateHeadings.filter((name) => !OPTIONAL_TEMPLATE_SECTIONS.has(name));
}

export function collectDrift(requiredSections, sourceControlSections) {
  if (isDeepStrictEqual(sourceControlSections, requiredSections)) {
    return [];
  }
  return [
    `drift: ${SOURCE_CONTROL_PATH} ${SOURCE_CONTROL_HEADING} ${formatList(sourceControlSections)} != ${TEMPLATE_PATH} required ## headings ${formatList(requiredSections)}`,
  ];
}

function emitErrors(messages) {
  for (const message of messages) {
    process.stderr.write(`::error file=${SOURCE_CONTROL_PATH}::${message}\n`);
    process.stderr.write(`${message}\n`);
  }
  process.stderr.write(`${CONTRACT_FOOTER}\n`);
}

async function runCheck(repoRoot) {
  const read = (relativePath) => readFile(path.join(repoRoot, relativePath), "utf8");
  const requiredSections = selectRequiredSections(parseTemplateHeadings(await read(TEMPLATE_PATH)));
  const sourceControlSections = parseSourceControlSections(await read(SOURCE_CONTROL_PATH));
  return {
    requiredSections,
    errors: collectDrift(requiredSections, sourceControlSections),
  };
}

const invokedDirectly = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;

if (invokedDirectly) {
  const repoRoot = process.argv[2]
    ? path.resolve(process.argv[2])
    : fileURLToPath(new URL("../..", import.meta.url));
  try {
    const { requiredSections, errors } = await runCheck(repoRoot);
    if (errors.length > 0) {
      emitErrors(errors);
      process.exit(1);
    }
    process.stdout.write(
      `pr-section-drift: ${SOURCE_CONTROL_PATH} matches ${TEMPLATE_PATH} ${formatList(requiredSections)}\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
