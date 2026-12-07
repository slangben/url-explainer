import { defineConfig, devices } from "@playwright/test";
import { V8_SERVER_DIR } from "./e2e/coverage/options.mjs";

// The e2e Gate. It runs against a production build (`next build` must have run
// first; the Gate runner does that, as a separate coverage build). The browser runs remotely in the pinned
// Playwright Docker image when PW_TEST_CONNECT_WS_ENDPOINT is set (the Gate
// runner sets it), so rendering is identical on every machine.

const PORT = Number(process.env.E2E_PORT ?? 3200);

// A coverage run (E2E_COVERAGE=1) serves the coverage build and records the
// server's V8 coverage, written when the server exits on SIGTERM.
const coverage = process.env.E2E_COVERAGE === "1";

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: true,
  retries: 0,
  // The Required flows reporter is a Gate: see e2e/required-flows.ts.
  reporter: [["list"], ["./e2e/required-flows-reporter.ts"]],
  // Snapshots are rendered in the pinned image, so one set serves every machine.
  snapshotPathTemplate: "{testDir}/__snapshots__/{testFilePath}/{arg}{ext}",
  expect: {
    // The visual tolerance: at most 0.1% of pixels may differ.
    toHaveScreenshot: { maxDiffPixelRatio: 0.001 },
    toMatchSnapshot: { maxDiffPixelRatio: 0.001 },
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `next start -p ${PORT}`,
    // Server-side Sentry stays off in tests (the browser side is intercepted).
    env: {
      SENTRY_ENABLED: "false",
      ...(coverage && { NODE_V8_COVERAGE: V8_SERVER_DIR }),
    },
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    // SIGTERM, not SIGKILL: the server must exit normally to write its coverage.
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
  },
});
