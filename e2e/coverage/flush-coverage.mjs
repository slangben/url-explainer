// Preloaded (NODE_OPTIONS=--import) into every process of the coverage build.
// Next stops its static-generation workers with SIGINT, which skips the V8
// coverage write at a normal exit. Flush it on the signal, then die by the
// same signal, so every process (the build itself on Ctrl-C included) exits
// exactly as it would without this preload.
import { takeCoverage } from "node:v8";

if (process.env.NODE_V8_COVERAGE) {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      takeCoverage();
      process.kill(process.pid, signal);
    });
  }
}
