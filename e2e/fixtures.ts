import { test as base, expect } from "@playwright/test";

// Every e2e test imports `test` from here, never from @playwright/test.
// No request from a test may reach production analytics or error monitoring.
const BLOCKED = [
  /^https?:\/\/gc\.zgo\.at\//, // GoatCounter script
  /^https?:\/\/[^/]+\.goatcounter\.com\//, // GoatCounter beacons
  /\/monitoring(\?|$)/, // Sentry tunnel route
  /^https?:\/\/[^/]+\.sentry\.io\//, // Sentry direct
];

export const test = base.extend({
  page: async ({ page }, provide) => {
    await page.route(
      (url) => BLOCKED.some((re) => re.test(url.href)),
      (route) => route.abort("blockedbyclient"),
    );
    await provide(page);
  },
});

export { expect };
