import { test, expect } from "./fixtures";

test("home page opens", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("URL Explainer — Parse and Annotate Any URL");
});

test("a share page links back to the home page", async ({ page }) => {
  const legacy = Buffer.from("https://example.com/a?b=c").toString("base64url");
  await page.goto(`/s/${legacy}`);
  await page.getByRole("link", { name: /Explain your own URL/ }).click();
  await expect(page).toHaveURL("/");
  await expect(page).toHaveTitle("URL Explainer — Parse and Annotate Any URL");
});
