import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".",
  globalSetup: "./global-setup.ts",
  use: { baseURL: "http://localhost:3100", browserName: "chromium" },
  webServer: {
    command: "rm -rf .v8-server && NODE_V8_COVERAGE=.v8-server npx next start -p 3100",
    cwd: "..",
    url: "http://localhost:3100",
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10000 },
  },
});
