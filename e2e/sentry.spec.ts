import { test, expect, SentryEnvelope } from "./fixtures";
import { scrubShareString, scrubShareDataInPlace } from "../app/lib/sentry-scrub";

const secretUrl = "https://private.example.com/reset?token=s3cr3t";
const legacy = Buffer.from(secretUrl).toString("base64url");

const itemTypes = (envelopes: SentryEnvelope[]) => envelopes.flatMap((e) => e.items.map((i) => i.type));

test("the Sentry demo routes are gone", async ({ request }) => {
  expect((await request.get("/sentry-example-page")).status()).toBe(404);
  expect((await request.get("/api/sentry-example-api")).status()).toBe(404);
});

test("no session replay is recorded without an error", async ({ page, sentry }) => {
  await page.goto(`/s/${legacy}`);
  // The pageload span is streamed once the page goes idle.
  await expect.poll(() => itemTypes(sentry), { timeout: 15_000 }).toContain("span");
  await page.waitForTimeout(1_000);
  expect(itemTypes(sentry)).not.toContain("replay_event");
  expect(itemTypes(sentry)).not.toContain("replay_recording");
});

test("an error on a share page reaches Sentry without personal data or share data", async ({ page, sentry }) => {
  await page.goto(`/s/${legacy}`);
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("e2e test error");
    });
  });
  await expect.poll(() => itemTypes(sentry), { timeout: 15_000 }).toContain("event");

  const event = sentry.flatMap((e) => e.items).find((i) => i.type === "event")?.payload as {
    user?: { ip_address?: string };
    request?: { url?: string };
    sdk?: { settings?: { infer_ip?: string } };
  };
  expect(event.user?.ip_address).toBeUndefined();
  // Sentry must not infer the visitor's IP address from the request either.
  expect(event.sdk?.settings?.infer_ip).toBe("never");
  expect(event.request?.url).toMatch(/\/s\/\[data\]$/);

  // The error's session replay is uploaded a few seconds later.
  await expect.poll(() => itemTypes(sentry), { timeout: 20_000 }).toContain("replay_event");
  // And the pageload span, which carries the page's URL in its attributes.
  await expect.poll(() => itemTypes(sentry), { timeout: 15_000 }).toContain("span");

  // Nothing sent to Sentry (errors, spans, breadcrumbs, replay events) carries the shared URL.
  for (const envelope of sentry) {
    expect(envelope.raw).not.toContain(legacy);
    expect(envelope.raw).not.toContain("s3cr3t");
    expect(envelope.raw).not.toContain("private.example.com");
  }
});

test("an error still reaches Sentry after a cyclic object was logged", async ({ page, sentry }) => {
  // Console calls become breadcrumbs, and scrubbing walks their arguments:
  // here, an object that contains itself (any script on the page could log one).
  await page.goto(`/s/${legacy}`);
  await page.evaluate((path) => {
    const state: Record<string, unknown> = { path };
    state.self = state;
    console.log(state);
    setTimeout(() => {
      throw new Error("e2e test error after a cyclic log");
    });
  }, `/s/${legacy}`);
  await expect.poll(() => itemTypes(sentry), { timeout: 15_000 }).toContain("event");
  for (const envelope of sentry) expect(envelope.raw).not.toContain(legacy);
});

test.describe("scrubbing share data", () => {
  test("replaces share data in any string, however deeply nested", () => {
    const v2 = Buffer.from(JSON.stringify({ v: 2, url: secretUrl, segments: [] })).toString("base64url");
    const event = {
      request: { url: `https://url-explainer.com/s/${legacy}` },
      urls: [`http://localhost/s/${legacy}`],
      breadcrumbs: [{ data: { from: `/s/${v2}`, to: "/" } }, { message: `GET /s/${legacy}/og` }],
      transaction: "/s/[data]",
      count: 3,
    };
    scrubShareDataInPlace(event);
    expect(event).toEqual({
      request: { url: "https://url-explainer.com/s/[data]" },
      urls: ["http://localhost/s/[data]"],
      breadcrumbs: [{ data: { from: "/s/[data]", to: "/" } }, { message: "GET /s/[data]/og" }],
      transaction: "/s/[data]",
      count: 3,
    });
  });

  test("tolerates cycles and leaves SDK-internal state alone", () => {
    const internal = { url: `/s/${legacy}` };
    const event: Record<string, unknown> = { message: `/s/${legacy}`, sdkProcessingMetadata: internal };
    event.self = event;
    scrubShareDataInPlace(event);
    expect(event.message).toBe("/s/[data]");
    expect(internal.url).toBe(`/s/${legacy}`);
  });

  test("leaves other paths alone", () => {
    expect(scrubShareString("https://url-explainer.com/sitemap.xml")).toBe("https://url-explainer.com/sitemap.xml");
    expect(scrubShareString("/static/s/x")).toBe("/static/s/x");
  });
});
