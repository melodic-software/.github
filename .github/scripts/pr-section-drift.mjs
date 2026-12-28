#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const TEMPLATE_PATH = ".github/PULL_REQUEST_TEMPLATE.md";
const SOURCE_CONTROL_PATH = "docs/conventions/source-control.yaml";
const SOURCE_CONTROL_HEADING = "pr_body_required_sections";
const STANDARDS_REPOSITORY_KEY = "standards_repository";
const REPOSITORY_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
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

export function parseStandardsRepository(yamlText, location = SOURCE_CONTROL_PATH) {
  const lines = yamlText.split(/\r?\n/);
  const keyRe = new RegExp(`^${STANDARDS_REPOSITORY_KEY}:(.*)$`);
  const matches = lines.flatMap((line) => {
    const match = line.match(keyRe);
    return match ? [match[1]] : [];
  });
  if (matches.length === 0) {
    return null;
  }
  if (matches.length > 1) {
    throw new DriftError(`${location}: ${STANDARDS_REPOSITORY_KEY} appears more than once`);
  }
  const value = matches[0]
    .replace(/\s+#.*$/, "")
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2");
  if (!REPOSITORY_SLUG_RE.test(value)) {
    throw new DriftError(`${location}: ${STANDARDS_REPOSITORY_KEY} must be an owner/repo slug`);
  }
  return value;
}

export function resolveSourceControlSections(yamlText, location = SOURCE_CONTROL_PATH) {
  const keyRe = new RegExp(`^${SOURCE_CONTROL_HEADING}:\\s*(#.*)?$`, "m");
  if (keyRe.test(yamlText)) {
    return {
      inherited: false,
      sections: parseSourceControlSections(yamlText, location),
    };
  }
  const standardsRepository = parseStandardsRepository(yamlText, location);
  if (standardsRepository !== null) {
    return {
      inherited: true,
      standardsRepository,
    };
  }
  throw new DriftError(
    `${location}: no top-level ${SOURCE_CONTROL_HEADING} list or ${STANDARDS_REPOSITORY_KEY} found`,
  );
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
  const resolved = resolveSourceControlSections(await read(SOURCE_CONTROL_PATH));
  if (resolved.inherited) {
    return {
      requiredSections,
      inherited: true,
      standardsRepository: resolved.standardsRepository,
      errors: [],
    };
  }
  return {
    requiredSections,
    inherited: false,
    errors: collectDrift(requiredSections, resolved.sections),
  };
}

const invokedDirectly = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;

if (invokedDirectly) {
  const repoRoot = process.argv[2]
    ? path.resolve(process.argv[2])
    : fileURLToPath(new URL("../..", import.meta.url));
  try {
    const { requiredSections, inherited, standardsRepository, errors } = await runCheck(repoRoot);
    if (errors.length > 0) {
      emitErrors(errors);
      process.exit(1);
    }
    if (inherited) {
      process.stdout.write(
        `pr-section-drift: ${SOURCE_CONTROL_PATH} inherits ${SOURCE_CONTROL_HEADING} from ${standardsRepository}; ${TEMPLATE_PATH} declares ${formatList(requiredSections)}\n`,
      );
    } else {
      process.stdout.write(
        `pr-section-drift: ${SOURCE_CONTROL_PATH} matches ${TEMPLATE_PATH} ${formatList(requiredSections)}\n`,
      );
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
