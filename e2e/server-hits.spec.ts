import type { APIRequestContext } from "@playwright/test";
import { test, expect, waitForCountJs } from "./fixtures";
import { encodeUrl } from "../app/lib/encoding";
import { ANALYTICS_EVENTS, ANALYTICS_PATHS } from "../app/lib/analytics";

// Server-side Hits: share pages and their OG images are counted by the
// server, through GoatCounter's count API (here a local fake, see
// e2e/fake-goatcounter.mjs). Hits can't be told apart by test, so this file
// runs alone, after every other test (see playwright.config.ts).

test.describe.configure({ mode: "serial" });

const FAKE = process.env.FAKE_GOATCOUNTER_URL!;

interface CountRequest {
  headers: Record<string, string>;
  body: { no_sessions: boolean; hits: Record<string, unknown>[] };
}

const secret = "https://private.example.com/reset?token=s3cr3t";
const LINKS = {
  v2: encodeUrl(JSON.stringify({ v: 2, url: secret, segments: [] })),
  legacy: encodeUrl(secret),
  invalid: "!!!!",
} as const;

async function countRequests(request: APIRequestContext): Promise<CountRequest[]> {
  return (await request.get(`${FAKE}/requests`)).json();
}

/** The count requests received once `count` have arrived and no more follow. */
async function waitForCountRequests(request: APIRequestContext, count: number) {
  await expect.poll(async () => (await countRequests(request)).length).toBeGreaterThanOrEqual(count);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return countRequests(request);
}

test.beforeEach(async ({ request }) => {
  await request.delete(`${FAKE}/requests`);
});

for (const [format, data] of Object.entries(LINKS)) {
  test(`a ${format} share page and its OG image each send one Hit`, async ({ page, request }) => {
    const response = await page.goto(`/s/${data}`);
    expect(response?.status()).toBe(200);
    expect(response?.headers()["cache-control"]).toContain("no-store");
    let received = await waitForCountRequests(request, 1);
    expect(received.map((r) => r.body.hits.map((h) => h.path))).toEqual([[`/s/:${format}`]]);

    // A link preview fetching the image, a bot, say, counts too.
    const og = await request.get(`/s/${data}/og`);
    expect(og.status()).toBe(200);
    expect(og.headers()["cache-control"]).toBe("no-store");
    expect(og.headers()["netlify-cdn-cache-control"]).toBe("no-store");
    received = await waitForCountRequests(request, 2);
    expect(received.map((r) => r.body.hits.map((h) => h.path))).toEqual([[`/s/:${format}`], [`/s/:${format}/og`]]);
  });
}

test("a Hit carries its registered path and a random session, nothing else", async ({ page, request }) => {
  await page.goto(`/s/${LINKS.legacy}`);
  await page.goto(`/s/${LINKS.legacy}`, { referer: "https://news.example.org/post" });
  await request.get(`/s/${LINKS.v2}/og`, { headers: { "User-Agent": "Twitterbot/1.0" } });
  const received = await waitForCountRequests(request, 3);
  expect(received).toHaveLength(3);

  const sessions = new Set<unknown>();
  for (const { headers, body } of received) {
    expect(headers.authorization).toBe("Bearer e2e-count-token");
    expect(headers["content-type"]).toBe("application/json");
    expect(body.no_sessions).toBe(true);
    expect(body.hits).toHaveLength(1);
    const [hit] = body.hits;
    // No IP, user agent, referrer, location or anything else: only these.
    expect(Object.keys(hit).sort()).toEqual(["path", "session", "title"]);
    expect(ANALYTICS_PATHS).toContain(hit.path);
    expect(hit.title).toBe(hit.path);
    expect(hit.session).toMatch(/^[0-9a-f-]{36}$/);
    sessions.add(hit.session);

    const sent = JSON.stringify({ headers, body });
    for (const data of Object.values(LINKS)) expect(sent).not.toContain(data);
    expect(sent).not.toContain("private.example.com");
    expect(sent).not.toContain("news.example.org");
    expect(sent).not.toContain("Twitterbot");
  }
  expect(sessions.size).toBe(3);
});

test("the browser sends no pageview on a share page, only clicks", async ({ page, beacons }) => {
  await page.goto(`/s/${LINKS.legacy}`);
  // Once count.js has loaded, a pageview would follow at once.
  await waitForCountJs(page);
  await page.waitForTimeout(1_000);
  expect(beacons).toEqual([]);

  await page.getByRole("button", { name: "Copy as Markdown" }).click();
  await expect.poll(() => beacons.map((b) => b.path)).toEqual([ANALYTICS_EVENTS.sharedUrlCopiedAsMarkdown]);
});

test("a Hit that GoatCounter answers 404 is sent once more", async ({ page, request }) => {
  await request.put(`${FAKE}/not-found/1`);
  await page.goto(`/s/${LINKS.legacy}`);
  const received = await waitForCountRequests(request, 2);
  expect(received.map((r) => r.body.hits.map((h) => h.path))).toEqual([["/s/:legacy"], ["/s/:legacy"]]);
});

test("a Hit that GoatCounter keeps answering 404 is sent only twice", async ({ page, request }) => {
  await request.put(`${FAKE}/not-found/5`);
  const response = await page.goto(`/s/${LINKS.legacy}`);
  expect(response?.status()).toBe(200);
  expect(await waitForCountRequests(request, 2)).toHaveLength(2);
});

test("a failing GoatCounter doesn't affect the response", async ({ page, request }) => {
  await request.put(`${FAKE}/failing`);
  const response = await page.goto(`/s/${LINKS.legacy}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByText(secret)).toBeVisible();
  const og = await request.get(`/s/${LINKS.legacy}/og`);
  expect(og.status()).toBe(200);
  expect(og.headers()["content-type"]).toBe("image/png");
  // Both were attempted (and answered 500).
  expect(await waitForCountRequests(request, 2)).toHaveLength(2);
});
