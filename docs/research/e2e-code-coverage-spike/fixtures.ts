import { test as base, expect } from "@playwright/test";
import { CoverageReport } from "monocart-coverage-reports";
import options from "./mcr.config.mjs";

export const test = base.extend<{ jsCoverage: void }>({
  jsCoverage: [async ({ page }, use) => {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await use();
    const cov = await page.coverage.stopJSCoverage();
    await new CoverageReport(options).add(cov);
  }, { auto: true }],
});
export { expect };
