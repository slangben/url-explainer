import { test, expect } from "./fixtures";
import { encodeUrl } from "../app/lib/encoding";
import { parseUrl } from "../app/lib/url-parser";

// Link previews: every Share link format gets a preview image, and a v2 link's
// image shows its stored URL and annotations.

const url = "https://example.com/docs/getting-started?lang=en#install";
const segments = parseUrl(url);
const annotated = segments.map((s) =>
  s.type === "search-param" ? { ...s, description: "Language of the docs" } : s,
);

const v2 = (segs: typeof segments) => encodeUrl(JSON.stringify({ v: 2, url, segments: segs }));
const legacy = encodeUrl(url);

async function ogImage(request: import("@playwright/test").APIRequestContext, data: string) {
  const response = await request.get(`/s/${data}/og`);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  return response.body();
}

test("every Share link format gets a PNG preview image", async ({ request }) => {
  for (const data of [v2(annotated), legacy, "!!!!"]) {
    expect((await ogImage(request, data)).length).toBeGreaterThan(0);
  }
});

test("a v2 Share link's preview shows its stored URL", async ({ request }) => {
  // With the same segments a legacy link would parse, the two images match:
  // the preview is of the stored URL, not of the v2 JSON.
  const plainV2 = await ogImage(request, v2(segments));
  expect(plainV2.equals(await ogImage(request, legacy))).toBe(true);
});

test("a v2 Share link's preview shows its annotations", async ({ request }) => {
  const withDescriptions = await ogImage(request, v2(annotated));
  expect(withDescriptions.equals(await ogImage(request, v2(segments)))).toBe(false);
});

test("an invalid Share link gets the fallback preview", async ({ request }) => {
  const fallback = await ogImage(request, "!!!!");
  expect(fallback.equals(await ogImage(request, legacy))).toBe(false);
  // Any undecodable data renders the same fallback image.
  expect(fallback.equals(await ogImage(request, "@@@@"))).toBe(true);
});

test("a Share link the renderer can't draw still gets a preview image", async ({ request }) => {
  // A segment that isn't one, as in a corrupted link.
  const broken = encodeUrl(JSON.stringify({ v: 2, url, segments: [null] }));
  expect((await ogImage(request, broken)).length).toBeGreaterThan(0);
});

test("a preview leaves Arabic text out and shows everything else", async ({ request }) => {
  // The font next/og fetches for Arabic uses an OpenType feature satori rejects.
  const preview = (text: string) => {
    // One length for every URL: the image's height depends on it. The padding is cut.
    const textUrl = `https://example.com/docs?q=${encodeURIComponent(text)}#install`.padEnd(300, "x");
    const described = parseUrl(textUrl).map((s) => (s.type === "hash" ? { ...s, description: `Install: ${text}` } : s));
    return ogImage(request, encodeUrl(JSON.stringify({ v: 2, url: textUrl, segments: described })));
  };
  for (const arabic of ["وصف باللغة العربية", "؟", "توضیح، فارسی"]) {
    expect((await preview(arabic)).equals(await preview("…")), arabic).toBe(true);
  }
});

test("a Share link with more segments than fit still gets a preview image", async ({ request }) => {
  const many = "https://example.com/a/b/c/d?e=1&f=2&g=3#h";
  expect((await ogImage(request, encodeUrl(many))).length).toBeGreaterThan(0);
});

test("a preview cuts long values and descriptions short", async ({ request }) => {
  const long = encodeUrl(
    JSON.stringify({
      v: 2,
      url: "https://example.com/",
      segments: [
        { id: "1", type: "pathname", label: "Path", value: "a-path-segment-longer-than-forty-characters", description: "" },
        {
          id: "2",
          type: "search-param",
          label: "Param",
          value: "a_parameter_name_over_20=and-a-value-that-is-longer-than-thirty",
          description: "A description that is longer than fifty characters, so it's cut",
        },
      ],
    }),
  );
  expect(await ogImage(request, long)).toMatchSnapshot("long-values-og.png");
});
