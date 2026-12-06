// monocart-coverage-reports options, shared by the e2e fixture (browser
// coverage, per test) and the report script (server and build coverage).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  reports: ["console-details", "v8", "json-summary"],
  // Browser chunks and the coverage build's server (and edge) chunks only.
  entryFilter: (entry) =>
    (entry.url.includes("/_next/static/chunks/") || entry.url.includes(`/${COVERAGE_DIST_DIR}/server/`)) &&
    hasSourceMap(entry),
  // Turbopack's source paths look like "[project]/app/page.tsx".
  sourcePath: (sourcePath) => sourcePath.replace(/^.*?\[project\]\//, ""),
  sourceFilter: (sourcePath) => APP_SOURCE.test(sourcePath),
  // The final guard: report over app source only.
  outputFilter: (file) => APP_SOURCE.test(file.sourcePath),
  // Files no test loads still show up, at 0%.
  all: { dir: [path.join(root, "app")], filter: { "**/*.{ts,tsx}": true, "**/*": false } },
};
