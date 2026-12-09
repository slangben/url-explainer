// Merges the e2e run's coverage into one report, after Playwright has exited
// (its SIGTERM made `next start` write its coverage):
// - browser coverage, added per test by the fixture into MCR's cache;
// - `next start` (pages, route handlers, the edge OG route);
// - `next build` (prerendered pages and metadata routes run only then).
// It then enforces the coverage Gate (see exclusions.mjs): 100% on every
// metric, with only reviewed exclusions. Missing inputs are errors, because a
// report without them would look plausible and be wrong.
import fs from "node:fs";
import path from "node:path";
import { CoverageReport } from "monocart-coverage-reports";
import { exclusionViolations, loadExclusions, thresholdViolations } from "./exclusions.mjs";
import { COVERAGE_DIR, COVERAGE_DIST_DIR, V8_BUILD_DIR, V8_SERVER_DIR, appSourceFiles, coverageOptions } from "./options.mjs";

function fail(title, violations) {
  console.error(`\n${title}:\n${violations.map((v) => `  - ${v}`).join("\n")}`);
  process.exit(1);
}

function requireCoverage(dir, what, mustContain) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  const found = files.some((f) => fs.readFileSync(path.join(dir, f), "utf8").includes(mustContain));
  if (!found) {
    throw new Error(`No ${what} coverage in ${dir}: expected a file mentioning ${mustContain}.`);
  }
}

requireCoverage(V8_SERVER_DIR, "`next start`", `/${COVERAGE_DIST_DIR}/server/app`);
requireCoverage(V8_BUILD_DIR, "`next build`", `/${COVERAGE_DIST_DIR}/server/app`);
if (!fs.existsSync(path.join(COVERAGE_DIR, ".cache"))) {
  throw new Error(`No browser coverage in ${COVERAGE_DIR}/.cache: did the e2e run collect any?`);
}

const report = new CoverageReport(coverageOptions);
await report.addFromDir(V8_SERVER_DIR);
await report.addFromDir(V8_BUILD_DIR);
const result = await report.generate();
if (!result || result.files.length === 0) throw new Error("The coverage report is empty.");
console.log(`Coverage report: ${path.relative(process.cwd(), path.join(COVERAGE_DIR, "index.html"))}`);

const sources = appSourceFiles().map((file) => ({ path: file, source: fs.readFileSync(file, "utf8") }));
const badExclusions = exclusionViolations(loadExclusions(), sources, (file) => fs.existsSync(file));
if (badExclusions.length > 0) fail("Coverage exclusions Gate failed", badExclusions);

const belowThreshold = thresholdViolations(result.files);
if (belowThreshold.length > 0) fail("Coverage Gate failed: every metric must be at 100%", belowThreshold);
