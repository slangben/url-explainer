// Preloaded (NODE_OPTIONS=--import) into the coverage build only. Next stops
// its static-generation workers with SIGINT, which skips the coverage V8
// writes at a normal exit; flush it on the signal instead.
import { takeCoverage } from "node:v8";

if (process.env.NODE_V8_COVERAGE) {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      takeCoverage();
      process.exit(0);
    });
  }
}
