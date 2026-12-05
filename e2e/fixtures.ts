import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import { Beacon, beaconViolation, parseBeacon } from "./analytics-gate";

// Every e2e test imports `test` from here, never from @playwright/test.
//
// No request from a test reaches production analytics or error monitoring:
// - GoatCounter's count.js is served from a pinned copy, and every beacon is
//   recorded instead of sent. After each test, every beacon must pass the
//   analytics Gate (registered paths and events, no share data).
// - Sentry is blocked.

const COUNT_JS = readFileSync(join(__dirname, "vendor", "goatcounter-count.js"), "utf8");

const SENTRY = [
  /\/monitoring(\?|$)/, // Sentry tunnel route
  /^https?:\/\/[^/]+\.sentry\.io\//, // Sentry direct
];

export const test = base.extend<{ beacons: Beacon[] }>({
  beacons: async ({}, provide) => {
    await provide([]);
  },

  page: async ({ page, beacons }, provide) => {
    // count.js refuses to count on localhost unless told otherwise.
    await page.addInitScript(() => {
      (window as unknown as { goatcounter: object }).goatcounter = { allow_local: true };
    });
    await page.route(/^https?:\/\/gc\.zgo\.at\/count\.js/, (route) =>
      route.fulfill({ contentType: "application/javascript", body: COUNT_JS }),
    );
    await page.route(/^https?:\/\/[^/]+\.goatcounter\.com\//, (route) => {
      beacons.push(parseBeacon(route.request().url()));
      return route.fulfill({ status: 204 });
    });
    await page.route(
      (url) => SENTRY.some((re) => re.test(url.href)),
      (route) => route.abort("blockedbyclient"),
    );

    await provide(page);

    const violations = beacons
      .map((b) => ({ b, why: beaconViolation(b) }))
      .filter((v) => v.why !== null)
      .map((v) => `${v.why}\n    ${v.b.url}`);
    expect(violations, "analytics Gate: beacons must be registered and carry no share data").toEqual([]);
  },
});

export { expect };

/** Wait until at least `count` beacons have been recorded. */
export async function waitForBeacons(beacons: Beacon[], count = 1) {
  await expect.poll(() => beacons.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(count);
}
