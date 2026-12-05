import { test, expect } from "./fixtures";

// ADR 0002: share pages carry the shared URL, which may contain private
// tokens, so search engines must never index them or their preview images.
// This is a Gate: removing these assertions weakens a Gate.

const v2 = Buffer.from(
  JSON.stringify({ v: 2, url: "https://example.com/a?token=x", segments: [] }),
).toString("base64url");
const legacy = Buffer.from("https://example.com/a?token=x").toString("base64url");
const invalid = "!!!!";

const GOOGLEBOT =
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

for (const [format, data] of [
  ["v2", v2],
  ["legacy", legacy],
  ["invalid", invalid],
] as const) {
  test(`a ${format} share page and its preview image are noindex`, async ({ request }) => {
    const pageResponse = await request.get(`/s/${data}`, { headers: { "user-agent": GOOGLEBOT } });
    expect(pageResponse.status()).toBe(200);
    expect(pageResponse.headers()["x-robots-tag"]).toMatch(/noindex/);
    expect(await pageResponse.text()).toMatch(/<meta name="robots" content="[^"]*noindex/);

    const og = await request.get(`/s/${data}/og`);
    expect(og.headers()["x-robots-tag"]).toMatch(/noindex/);
  });
}

test("a share page in a browser carries the robots meta tag", async ({ page }) => {
  await page.goto(`/s/${legacy}`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});

test("the home page stays indexable", async ({ request }) => {
  const response = await request.get("/", { headers: { "user-agent": GOOGLEBOT } });
  expect(response.headers()["x-robots-tag"] ?? "").not.toMatch(/noindex/);
  expect(await response.text()).not.toMatch(/<meta name="robots" content="[^"]*noindex/);
});

test("share pages keep their link preview metadata", async ({ request }) => {
  const html = await (await request.get(`/s/${legacy}`, { headers: { "user-agent": GOOGLEBOT } })).text();
  expect(html).toContain(`<meta property="og:image" content="https://url-explainer.com/s/${legacy}/og"`);
  expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
  expect(html).toContain(`<link rel="canonical" href="https://url-explainer.com/s/${legacy}"`);
});
