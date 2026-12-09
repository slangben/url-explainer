import { test, expect, waitForBeacons, waitForCountJs } from "./fixtures";
import { beaconViolation, parseBeacon } from "./analytics-gate";

// Share pages are counted by the server: see server-hits.spec.ts.
const v2 = Buffer.from(
  JSON.stringify({
    v: 2,
    url: "https://private.example.com/reset?token=s3cr3t",
    segments: [{ id: "1", type: "search-param", label: "token", value: "s3cr3t", description: "secret" }],
  }),
).toString("base64url");
const legacy = Buffer.from("https://private.example.com/reset?token=s3cr3t").toString("base64url");

test("a pageview is still counted when count.js loads late", async ({ page, beacons }) => {
  // The page counts itself once count.js has loaded, however long that takes
  // (up to ~10s). Delay it well past the page's first attempt.
  await page.route(/^https?:\/\/gc\.zgo\.at\/count\.js/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.fallback();
  });
  await page.goto("/");
  await waitForBeacons(beacons);
  expect(beacons.filter((b) => !b.event).map((b) => b.path)).toEqual(["/"]);
});

test("the home page reports itself as /", async ({ page, beacons }) => {
  await page.goto("/");
  await waitForBeacons(beacons);
  expect(beacons.filter((b) => !b.event).map((b) => b.path)).toEqual(["/"]);
});

test("a page reached from a share page doesn't report the share page as referrer", async ({ page, beacons }) => {
  await page.goto(`/s/${legacy}`);
  // A full page load, so the browser sends the share page as referrer.
  await page.evaluate((home) => (window.location.href = home), new URL("/", page.url()).href);
  await page.waitForURL("/");
  await waitForBeacons(beacons);

  const home = beacons.find((b) => !b.event && b.path === "/");
  expect(home?.referrer).toBe("");
});

test("a referrer from another site is reported", async ({ page, beacons }) => {
  await page.goto("/", { referer: "https://news.example.org/some/post" });
  await waitForBeacons(beacons);
  expect(beacons.find((b) => !b.event)?.referrer).toBe("https://news.example.org/some/post");
});

for (const [after, counted] of [
  [5_000, true],
  [11_000, false],
] as const) {
  test(`count.js blocked for ${after / 1000}s: the page ${counted ? "still counts" : "has given up"}`, async ({ page, beacons }) => {
    // Blocked (by an ad blocker, say), then loaded `after` ms later.
    let blocked = true;
    await page.route(/^https?:\/\/gc\.zgo\.at\/count\.js/, (route) => (blocked ? route.abort() : route.fallback()));
    await page.clock.install();
    await page.goto("/");
    await page.clock.runFor(after);

    blocked = false;
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.src = "https://gc.zgo.at/count.js";
      script.dataset.goatcounter = "https://slangben.goatcounter.com/count";
      document.head.append(script);
    });
    await waitForCountJs(page);
    await page.clock.runFor(1_000);

    if (counted) await waitForBeacons(beacons);
    else await page.waitForTimeout(1_000);
    expect(beacons.filter((b) => !b.event).map((b) => b.path)).toEqual(counted ? ["/"] : []);
  });
}

test("click events send their registered name", async ({ page, beacons }) => {
  await page.goto(`/s/${legacy}`);
  // Clicks are bound once count.js has loaded.
  await waitForCountJs(page);
  await page.getByRole("link", { name: /Explain your own URL/ }).click();
  await expect.poll(() => beacons.filter((b) => b.event).map((b) => b.path)).toEqual(["Explain your own URL clicked"]);
});

test.describe("the analytics Gate", () => {
  const beacon = (params: Record<string, string>) =>
    parseBeacon(`https://slangben.goatcounter.com/count?${new URLSearchParams(params)}`);

  test("rejects unregistered paths and events", () => {
    expect(beaconViolation(beacon({ p: "/somewhere" }))).toMatch(/unregistered path/);
    expect(beaconViolation(beacon({ p: "Made-up event", e: "true" }))).toMatch(/unregistered event/);
  });

  test("rejects share data in any field", () => {
    expect(beaconViolation(beacon({ p: `/s/${legacy}` }))).not.toBeNull();
    expect(beaconViolation(beacon({ p: "/", r: `https://url-explainer.com/s/${legacy}` }))).toMatch(/referrer/);
    expect(beaconViolation(beacon({ p: "/s/:v2", t: `URL Explained /s/${v2}` }))).toMatch(/title/);
  });

  test("accepts registered labels and events", () => {
    expect(beaconViolation(beacon({ p: "/s/:v2", t: "/s/:v2" }))).toBeNull();
    expect(beaconViolation(beacon({ p: "Share URL clicked", e: "true" }))).toBeNull();
  });
});
