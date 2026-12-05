import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = process.cwd();

// Only bundles that carry a sourcemap can be mapped back to app/**/*.ts(x);
// unmapped Next runtime/wrapper chunks would otherwise show up as .next/... rows.
const hasMap = (entry) => {
  if (entry.source) return entry.source.includes("sourceMappingURL=");
  if (!entry.url.startsWith("file:")) return true;
  const f = fileURLToPath(entry.url);
  return fs.existsSync(f) && fs.readFileSync(f, "utf8").includes("sourceMappingURL=");
};

export default {
  name: "spike",
  outputDir: path.join(root, "coverage"),
  reports: ["console-details", "v8", "json-summary"],
  // keep only app chunks: browser _next/static and server .next/server files
  entryFilter: (entry) =>
    (entry.url.includes("/_next/static/chunks/") || entry.url.includes("/.next/server/")) && hasMap(entry),
  sourceFilter: (p) => /^(app\/.*|instrumentation(-client)?)\.tsx?$/.test(p),
  // final guard: report and threshold only over app source files
  outputFilter: (file) => /^(app\/.*|instrumentation(-client)?)\.tsx?$/.test(file.sourcePath),
  sourcePath: (p) => p.replace(/^.*?\[project\]\//, "").replace(/^.*?\.claude\/worktrees\/[^/]+\//, ""),
  all: { dir: [path.join(root, "app")], filter: { "**/*.{ts,tsx}": true, "**/*": false } },
};
