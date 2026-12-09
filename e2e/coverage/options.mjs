// monocart-coverage-reports options, shared by the e2e fixture (browser
// coverage, per test) and the report script (server and build coverage).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { excludedFiles, hasRuntimeCode, loadExclusions } from "./exclusions.mjs";

// The repo root: Playwright and the report always run from there (Playwright
// loads this file as CommonJS, so import.meta isn't available).
const root = process.cwd();

/** Coverage output: the HTML report, summaries, and MCR's cache between processes. */
export const COVERAGE_DIR = path.join(root, "coverage");
/** Raw NODE_V8_COVERAGE output of `next build` and `next start`. */
export const V8_BUILD_DIR = path.join(root, ".v8", "build");
export const V8_SERVER_DIR = path.join(root, ".v8", "server");
/** The coverage build's own output folder, never the deployable `.next`. */
export const COVERAGE_DIST_DIR = ".next-coverage";

const APP_SOURCE = /^(app\/.*|instrumentation(-client)?)\.tsx?$/;

// Whole files left out by an entry in exclusions.json.
const EXCLUDED = excludedFiles(loadExclusions());

/** Whether a repo-relative path is app source that coverage counts. */
export function isCountedSource(sourcePath) {
  return APP_SOURCE.test(sourcePath) && !EXCLUDED.has(sourcePath);
}

/** Every app source file, repo-relative. */
export function appSourceFiles() {
  const files = fs.readdirSync(root).filter((f) => APP_SOURCE.test(f));
  for (const entry of fs.readdirSync(path.join(root, "app"), { recursive: true })) {
    const file = path.join("app", entry);
    if (APP_SOURCE.test(file)) files.push(file);
  }
  return files.sort();
}

// Only chunks with a source map can be mapped back to app source; Next's
// runtime and wrapper chunks would otherwise show up as rows of their own.
function hasSourceMap(entry) {
  if (entry.source) return entry.source.includes("sourceMappingURL=");
  if (!entry.url.startsWith("file:")) return true;
  const file = fileURLToPath(entry.url);
  return fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("sourceMappingURL=");
}

export const coverageOptions = {
  name: "URL Explainer e2e coverage",
  outputDir: COVERAGE_DIR,
  // Text in the Gate's output, HTML to browse, JSON for tooling.
  reports: ["console-details", "v8", "json-summary", "lcovonly"],
  // Browser chunks and the coverage build's server (and edge) chunks only.
  entryFilter: (entry) =>
    (entry.url.includes("/_next/static/chunks/") || entry.url.includes(`/${COVERAGE_DIST_DIR}/server/`)) &&
    hasSourceMap(entry),
  // Turbopack's source paths look like "[project]/app/page.tsx".
  sourcePath: (sourcePath) => sourcePath.replace(/^.*?\[project\]\//, ""),
  sourceFilter: isCountedSource,
  // The final guard: report over counted app source only.
  outputFilter: (file) => isCountedSource(file.sourcePath),
  // Files no test loads still show up, at 0%, unless they hold only types.
  all: {
    dir: [path.join(root, "app")],
    filter: (filePath) => {
      const file = path.relative(root, path.resolve(root, filePath));
      return isCountedSource(file) && hasRuntimeCode(fs.readFileSync(path.join(root, file), "utf8"), file);
    },
  },
};
