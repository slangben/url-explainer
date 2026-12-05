// Run after Playwright exits: the server flushed NODE_V8_COVERAGE on SIGTERM -> process.exit(0).
import path from "node:path";
import { CoverageReport } from "monocart-coverage-reports";
import options from "./mcr.config.mjs";

const mcr = new CoverageReport({
  ...options,
  onEnd: (r) => {
    const bad = ["lines", "branches", "functions"].filter((k) => r.summary[k].pct < 100);
    if (bad.length) throw new Error("coverage below 100%: " + bad.map((k) => `${k}=${r.summary[k].pct}`).join(" "));
  },
});
for (const d of process.argv.slice(2)) await mcr.addFromDir(path.resolve(d));
await mcr.generate();
