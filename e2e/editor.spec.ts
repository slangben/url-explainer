import { test, expect } from "./fixtures";
import { URL_INPUT, library, parse, recordClipboard } from "./helpers";

// The URL editor: parsing, editing segments, sharing and saving.

test("Enter parses; an empty URL parses to nothing", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder(URL_INPUT);

  await input.fill("   ");
  await input.press("Enter");
  await expect(page.getByPlaceholder("Add a description…")).toHaveCount(0);

  await input.fill("http://example.com/docs");
  await input.press("End"); // other keys don't parse
  await expect(page.getByPlaceholder("Add a description…")).toHaveCount(0);
  await input.press("Enter");
  await expect(page.getByRole("textbox", { name: "Path value" })).toHaveValue("docs");

  // Typing again hides the parsed segments until the next parse.
  await input.fill("example.com/other");
  await expect(page.getByPlaceholder("Add a description…")).toHaveCount(0);
});

test("a URL given with http:// keeps it in its Share link", async ({ page }) => {
  await page.goto("/");
  await parse(page, "http://example.com/docs");
  await page.getByRole("button", { name: "Share" }).click();
  const link = await page.getByRole("textbox", { name: "Shareable link" }).inputValue();
  await page.goto(link);
  await expect(page.getByText("http://example.com/docs")).toBeVisible();
});

test("editing segments rewrites the URL", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder(URL_INPUT);
  await parse(page, "example.com:8080/docs/start?lang=en&x=1#top");

  await page.getByRole("textbox", { name: "Path value" }).first().fill("guides");
  await expect(input).toHaveValue("https://example.com:8080/guides/start?lang=en&x=1#top");

  await page.getByRole("textbox", { name: "Param name" }).first().fill("language");
  await page.getByRole("textbox", { name: "Param value" }).first().fill("de");
  await expect(input).toHaveValue("https://example.com:8080/guides/start?language=de&x=1#top");

  // Characters that can't appear in a URL are dropped.
  await page.getByRole("textbox", { name: "Fragment value" }).fill("a b<c>");
  await expect(input).toHaveValue("https://example.com:8080/guides/start?language=de&x=1#abc");

  // Descriptions don't change the URL.
  await page.getByRole("textbox", { name: "Fragment description" }).fill("Jumps to the top");
  await expect(input).toHaveValue("https://example.com:8080/guides/start?language=de&x=1#abc");

  // Removing segments: an empty path is "/", no params means no "?", no fragment no "#".
  const remove = page.getByRole("button", { name: "Remove segment" });
  await expect(remove).toHaveCount(6); // port, 2 paths, 2 params, fragment
  for (let i = 0; i < 6; i++) await remove.first().click();
  await expect(input).toHaveValue("https://example.com/");
});

test("segments can be added, and the menu closes on a click elsewhere", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder(URL_INPUT);
  await parse(page, "example.com");
  const add = page.getByRole("button", { name: "+ Add segment" });
  const menuItem = (name: string) => page.getByRole("button", { name, exact: true });

  // The button opens and closes the menu; a click elsewhere closes it too.
  await add.click();
  await expect(menuItem("Query param")).toBeVisible();
  await add.click();
  await expect(menuItem("Query param")).toBeHidden();
  await add.click();
  await page.getByRole("heading", { name: "URL Explainer" }).click();
  await expect(menuItem("Query param")).toBeHidden();

  await add.click();
  await menuItem("Path").click();
  await page.getByRole("textbox", { name: "Path value" }).fill("docs");
  await add.click();
  await menuItem("Query param").click();
  await add.click();
  await menuItem("Fragment").click();
  await page.getByRole("textbox", { name: "Fragment value" }).fill("top");
  await expect(input).toHaveValue("https://example.com/docs?key=value#top");
});

test("an unparseable URL can still be built up from segments", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder(URL_INPUT);
  await parse(page, "http://");

  // It's kept as one custom segment...
  await expect(page.getByRole("textbox", { name: "Invalid URL value" })).toHaveValue("http://");
  await expect(page.getByRole("textbox", { name: "Invalid URL description" })).toHaveValue(
    "Could not parse this as a valid URL",
  );

  // ...and segments added to it build a URL with the default protocol.
  await page.getByRole("button", { name: "+ Add segment" }).click();
  await page.getByRole("button", { name: "Path", exact: true }).click();
  await page.getByRole("textbox", { name: "Path value" }).fill("docs");
  await expect(input).toHaveValue("https:///docs");
});

test("the Share link can be copied", async ({ page }) => {
  const copied = await recordClipboard(page);
  await page.clock.install();
  await page.goto("/");
  await parse(page, "example.com/docs");
  await page.getByRole("button", { name: "Share" }).click();
  const link = await page.getByRole("textbox", { name: "Shareable link" }).inputValue();

  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied!" })).toBeVisible();
  expect(await copied()).toEqual([link]);

  await page.clock.runFor(2_000);
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
});

test("the save dialog: title, folder, keys and cancel", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await library(page).getByRole("button", { name: "New folder" }).click();
  await parse(page, "example.com/docs");
  const save = page.getByRole("button", { name: "Save", exact: true });
  const title = page.getByPlaceholder("Title");
  const folder = page.getByRole("combobox");

  // Cancel and Escape close it without saving.
  await save.click();
  await expect(title).toHaveValue("https://example.com/docs");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(title).toBeHidden();
  await save.click();
  await title.press("Escape");
  await expect(title).toBeHidden();

  // An empty title saves under the URL; Enter saves; a folder can be picked
  // and unpicked.
  await save.click();
  await folder.selectOption({ label: "New Folder" });
  await folder.selectOption({ label: "No folder" });
  await folder.selectOption({ label: "New Folder" });
  await title.fill("");
  await title.press("End");
  await title.press("Enter");
  await expect(page.getByRole("button", { name: "Saved ✓" })).toBeVisible();
  await page.clock.runFor(2_000);
  await expect(save).toBeVisible();

  // It's in the folder: collapsing the folder hides it.
  const saved = library(page).getByText("https://example.com/docs");
  await expect(saved).toBeVisible();
  await library(page).getByText("New Folder", { exact: true }).click();
  await expect(saved).toBeHidden();
});

for (const [why, storage] of [
  ["without the Storage API (an insecure context)", "undefined"],
  ["where storage can't be made persistent", "{}"],
] as const) {
  test(`saving works ${why}`, async ({ page }) => {
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "storage", { value: JSON.parse(value === "undefined" ? "null" : value) ?? undefined });
    }, storage);
    await page.goto("/");
    await parse(page, "example.com/docs");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Save", exact: true }).last().click();
    await expect(library(page).getByText("https://example.com/docs")).toBeVisible();
  });
}
