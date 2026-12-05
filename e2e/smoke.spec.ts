import { test, expect } from "./fixtures";

test("home page opens", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("URL Explainer");
});

test("theme toggle switches between light and dark", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  const toggle = page.getByTitle(/Switch to (dark|light) mode/);
  const startDark = (await html.getAttribute("class"))?.includes("dark") ?? false;

  await toggle.click();
  await expect(html).toHaveClass(startDark ? /light/ : /dark/);
  await expect(toggle).toHaveAttribute("title", startDark ? "Switch to dark mode" : "Switch to light mode");

  await page.reload();
  await expect(html).toHaveClass(startDark ? /light/ : /dark/);
});

test("a share page links back to the home page", async ({ page }) => {
  const legacy = Buffer.from("https://example.com/a?b=c").toString("base64url");
  await page.goto(`/s/${legacy}`);
  await page.getByRole("link", { name: /Explain your own URL/ }).click();
  await expect(page).toHaveURL("/");
  await expect(page).toHaveTitle("URL Explainer");
});
