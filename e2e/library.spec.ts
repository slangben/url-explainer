import { test, expect } from "./fixtures";

test("a URL saved to the Library loads back into the editor", async ({ page }) => {
  await page.goto("/");
  const urlInput = page.getByPlaceholder("example.com/path?key=value#section");

  // Annotate and save the first URL.
  await urlInput.fill("example.com/docs?lang=en");
  await page.getByRole("button", { name: "Parse" }).click();
  await page.getByPlaceholder("Add a description…").first().fill("The docs section");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByPlaceholder("Title").fill("Docs link");
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(page.getByText("Docs link")).toBeVisible();

  // Save a second URL.
  await urlInput.fill("example.com/blog#latest");
  await page.getByRole("button", { name: "Parse" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByPlaceholder("Title").fill("Blog link");
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(page.getByText("Blog link")).toBeVisible();

  // Loading each saved URL replaces the editor's contents, annotations included.
  await page.getByText("Docs link").click();
  await expect(urlInput).toHaveValue("https://example.com/docs?lang=en");
  await expect(page.getByPlaceholder("Add a description…").first()).toHaveValue("The docs section");

  await page.getByText("Blog link").click();
  await expect(urlInput).toHaveValue("https://example.com/blog#latest");

  await page.getByText("Docs link").click();
  await expect(urlInput).toHaveValue("https://example.com/docs?lang=en");
});
