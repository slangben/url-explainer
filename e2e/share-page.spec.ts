import { test, expect } from "./fixtures";
import { encodeUrl } from "../app/lib/encoding";

// Share links the app wouldn't make itself, but that can still arrive: they
// must show what they can, and their preview image must still render.

async function expectPreview(request: import("@playwright/test").APIRequestContext, data: string) {
  const og = await request.get(`/s/${data}/og`);
  expect(og.status()).toBe(200);
  expect(og.headers()["content-type"]).toBe("image/png");
}

test("a legacy link to text that isn't a URL shows the text as one segment", async ({ page, request }) => {
  const data = encodeUrl("not a url");
  await page.goto(`/s/${data}`);
  const main = page.getByRole("main");
  await expect(main.getByText("not a url", { exact: true }).first()).toBeVisible();
  await expect(main.getByText("Invalid URL", { exact: true })).toBeVisible();
  await expect(main.getByText("Could not parse this as a valid URL")).toBeVisible();
  await expectPreview(request, data);
});

test("a v2 link with a segment type the app doesn't know lists that segment last", async ({ page, request }) => {
  const data = encodeUrl(
    JSON.stringify({
      v: 2,
      url: "https://example.com/docs#top",
      segments: [
        { id: "p", type: "pathname", label: "Path", value: "docs", description: "The docs" },
        { id: "x", type: "from-the-future", label: "Novelty", value: "new", description: "A newer kind of segment" },
        { id: "h", type: "hash", label: "Fragment", value: "top", description: "The top" },
      ],
    }),
  );
  await page.goto(`/s/${data}`);
  const cards = page.getByRole("main").locator("p.text-sm");
  await expect(cards).toHaveText(["The docs", "The top", "A newer kind of segment"]);
  await expectPreview(request, data);
});
