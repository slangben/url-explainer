// The coverage Gate's rules, kept apart from the report so the e2e suite can
// test them (e2e/coverage.spec.ts):
// - every metric of every app source file must be at 100%;
// - code may be left out only by an entry in exclusions.json, which gives a
//   reason; a whole file is listed in the entry, a part of one is marked with
//   a comment naming the entry: /* v8 ignore next -- coverage-exclusion: <id> */
// - files with no runtime code (only types) can't be covered and aren't counted.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = process.cwd();
export const EXCLUSIONS_FILE = path.join(root, "e2e", "coverage", "exclusions.json");

/** @typedef {{ reason: string, files?: string[] }} Exclusion */

/** @returns {Record<string, Exclusion>} */
export function loadExclusions() {
  return JSON.parse(fs.readFileSync(EXCLUSIONS_FILE, "utf8"));
}

/** Repo-relative paths of the files excluded as a whole. */
export function excludedFiles(exclusions) {
  return new Set(Object.values(exclusions).flatMap((e) => e.files ?? []));
}

/** Whether a TypeScript file compiles to anything (a file of only types doesn't). */
export function hasRuntimeCode(source, fileName = "file.tsx") {
  const { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve, removeComments: true },
  });
  return outputText.replace(/export\s*\{\s*\};?/g, "").trim() !== "";
}

// The comments monocart honors to leave code out of coverage, and Istanbul's.
const IGNORE_COMMENT = /^(v8 ignore|c8 ignore|node:coverage|istanbul ignore)/i;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const NAMED = /--\s*coverage-exclusion:\s*([\w-]+)/;

/**
 * Why the exclusions aren't allowed, if they aren't.
 * @param {Record<string, Exclusion>} exclusions
 * @param {{ path: string, source: string }[]} sources app source files
 * @param {(file: string) => boolean} exists
 */
export function exclusionViolations(exclusions, sources, exists) {
  const violations = [];
  const used = new Set();
  for (const { path: file, source } of sources) {
    for (const match of source.matchAll(COMMENT)) {
      const text = match[0].startsWith("//") ? match[0].slice(2) : match[0].slice(2, -2);
      if (!IGNORE_COMMENT.test(text.trim())) continue;
      const line = source.slice(0, match.index).split("\n").length;
      const id = text.match(NAMED)?.[1];
      if (!id) violations.push(`${file}:${line}: "${text.trim()}" names no coverage exclusion`);
      else if (!exclusions[id]) violations.push(`${file}:${line}: "${id}" is not in exclusions.json`);
      else used.add(id);
    }
  }
  for (const [id, entry] of Object.entries(exclusions)) {
    if (!entry.reason?.trim()) violations.push(`exclusion "${id}" gives no reason`);
    for (const file of entry.files ?? []) {
      if (!exists(file)) violations.push(`exclusion "${id}" lists ${file}, which doesn't exist`);
      used.add(id);
    }
    if (!used.has(id)) violations.push(`exclusion "${id}" is used by no file and no comment`);
  }
  return violations;
}

const METRICS = ["lines", "branches", "functions", "statements"];

/**
 * Every file below 100% on a metric.
 * @param {{ sourcePath: string, summary: Record<string, { total: number, covered: number }> }[]} files
 */
export function thresholdViolations(files) {
  const violations = [];
  for (const file of files) {
    for (const metric of METRICS) {
      const { total = 0, covered = 0 } = file.summary[metric] ?? {};
      if (covered < total) violations.push(`${file.sourcePath}: ${metric} ${covered}/${total}`);
    }
  }
  return violations;
}
