import { defineConfig, devices } from "@playwright/test";

// The e2e Gate. It runs against a production build (`next build` must have run
// first; the Gate runner does that). The browser runs remotely in the pinned
// Playwright Docker image when PW_TEST_CONNECT_WS_ENDPOINT is set (the Gate
// runner sets it), so rendering is identical on every machine.

const PORT = Number(process.env.E2E_PORT ?? 3200);

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: true,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `next start -p ${PORT}`,
    // Server-side Sentry stays off in tests (the browser side is intercepted).
    env: { SENTRY_ENABLED: "false" },
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    // SIGTERM lets the server flush V8 coverage once coverage is collected.
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
