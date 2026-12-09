import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { CoverageReport } from "monocart-coverage-reports";
import { Beacon, beaconViolation, parseBeacon } from "./analytics-gate";
import { coverageOptions } from "./coverage/options.mjs";

// Every e2e test imports `test` from here, never from @playwright/test.
//
// No request from a test reaches production analytics or error monitoring:
// - GoatCounter's count.js is served from a pinned copy, and every beacon is
//   recorded instead of sent. After each test, every beacon must pass the
//   analytics Gate (registered paths and events, no share data).
// - Sentry envelopes sent through the tunnel route are recorded instead of
//   sent; direct requests to sentry.io are blocked.
//
// In a coverage run (E2E_COVERAGE=1, set by the Gate runner), each page's
// browser coverage is collected and added to the coverage report.

const COUNT_JS = readFileSync(join(__dirname, "vendor", "goatcounter-count.js"), "utf8");

const COLLECT_COVERAGE = process.env.E2E_COVERAGE === "1";

const SENTRY_TUNNEL = /^https?:\/\/[^/]+\/monitoring(\?|$)/;
const SENTRY_DIRECT = /^https?:\/\/[^/]+\.sentry\.io\//;

/** A Sentry envelope as sent by the browser SDK through the tunnel route. */
export interface SentryEnvelope {
  /** The envelope's items (header + payload), JSON-parsed where possible. */
  items: { type: string; payload: unknown }[];
  /** The whole body as text, for "contains" checks. Binary items are mangled. */
  raw: string;
}

function parseEnvelope(body: Buffer): SentryEnvelope {
  const raw = body.toString("utf8");
  const lines = raw.split("\n");
  const items: SentryEnvelope["items"] = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    try {
      const header = JSON.parse(lines[i]);
      let payload: unknown = lines[i + 1];
      try {
        payload = JSON.parse(lines[i + 1]);
      } catch {
        // binary payload, e.g. a compressed replay recording
      }
      items.push({ type: header.type, payload });
    } catch {
      break;
    }
  }
  return { items, raw };
}

export const test = base.extend<{ beacons: Beacon[]; sentry: SentryEnvelope[] }>({
  beacons: async ({}, provide) => {
    await provide([]);
  },

  sentry: async ({}, provide) => {
    await provide([]);
  },

  page: async ({ page, beacons, sentry }, provide) => {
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
    await page.route(SENTRY_TUNNEL, (route) => {
      sentry.push(parseEnvelope(route.request().postDataBuffer() ?? Buffer.alloc(0)));
      return route.fulfill({ status: 200, body: "{}" });
    });
    await page.route(SENTRY_DIRECT, (route) => route.abort("blockedbyclient"));

    if (COLLECT_COVERAGE) {
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      // When a document is replaced, V8 drops its scripts' counts, so take
      // the coverage so far before every goto and reload.
      for (const method of ["goto", "reload"] as const) {
        const original = page[method].bind(page) as (...args: unknown[]) => Promise<unknown>;
        (page as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
          await addCoverage(await page.coverage.stopJSCoverage());
          await page.coverage.startJSCoverage({ resetOnNavigation: false });
          return original(...args);
        };
      }
    }

    await provide(page);

    if (COLLECT_COVERAGE) await addCoverage(await page.coverage.stopJSCoverage());

    const violations = beacons
      .map((b) => ({ b, why: beaconViolation(b) }))
      .filter((v) => v.why !== null)
      .map((v) => `${v.why}\n    ${v.b.url}`);
    expect(violations, "analytics Gate: beacons must be registered and carry no share data").toEqual([]);
  },
});

export { expect };

/** Add a page's browser coverage to the report (see e2e/coverage). */
async function addCoverage(coverage: Awaited<ReturnType<Page["coverage"]["stopJSCoverage"]>>) {
  if (coverage.length > 0) await new CoverageReport(coverageOptions).add(coverage);
}

/** Wait until at least `count` beacons have been recorded. */
export async function waitForBeacons(beacons: Beacon[], count = 1) {
  await expect.poll(() => beacons.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(count);
}

/** Wait until count.js has loaded (and the page has counted itself or bound its clicks). */
export async function waitForCountJs(page: Page) {
  await page.waitForFunction(
    () => typeof (window as unknown as { goatcounter: { count?: unknown } }).goatcounter.count === "function",
  );
}
