import { test, expect } from "./fixtures";

const enc = (s: string) => Buffer.from(s).toString("base64url");

test("home + editor", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("example.com/path?key=value#section").fill("https://a.example.com/x/y?q=1#h");
  await page.getByRole("button", { name: "Parse" }).click();
  await expect(page.getByRole("button", { name: "Remove segment" }).first()).toBeVisible();
});

test("share page", async ({ page }) => {
  await page.goto("/s/" + enc("https://b.example.com/p?z=2"));
  await expect(page.locator("body")).toContainText("b.example.com");
});

test("og image", async ({ request }) => {
  const r = await request.get("/s/" + enc("https://c.example.com/") + "/og");
  expect(r.status()).toBe(200);
  expect(r.headers()["content-type"]).toContain("image/png");
});
