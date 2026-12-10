import { deflateRawSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { URL_INPUT, library, parse, recordClipboard, renameFolder, saveToLibrary } from "./helpers";

// The Library: folders, saved URLs, menus, drag and drop, Export keys.

const menu = (page: Page, name: string) =>
  library(page).getByRole("button", { name: `Actions for ${name}`, exact: true });
const action = (page: Page, name: string) => library(page).getByRole("button", { name, exact: true });

async function newFolder(page: Page, name: string) {
  await library(page).getByRole("button", { name: "New folder" }).click();
  await renameFolder(page, "New Folder", name);
}

/** An Export key for a hand-written bundle, as the app compresses them. */
function exportKey(bundle: object) {
  return deflateRawSync(JSON.stringify(bundle)).toString("base64url");
}

async function importKey(page: Page, key: string) {
  await library(page).getByRole("button", { name: "Import from key" }).click();
  await library(page).getByPlaceholder("Paste export key…").fill(key);
  await action(page, "Import").click();
}

test("deleting asks first, and says when a folder has contents", async ({ page }) => {
  const dialogs: string[] = [];
  let accept = false;
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    return accept ? dialog.accept() : dialog.dismiss();
  });
  await page.goto("/");
  await newFolder(page, "Empty");
  await newFolder(page, "Docs");
  await menu(page, "Docs").click();
  await action(page, "New subfolder").click();
  await renameFolder(page, "New Folder", "Guides");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");
  await parse(page, "example.com/blog");
  await saveToLibrary(page, "Blog link");

  // Dismissed: nothing is deleted.
  await menu(page, "Blog link").click();
  await action(page, "Delete").click();
  await menu(page, "Empty").click();
  await action(page, "Delete").click();
  await menu(page, "Docs").click();
  await action(page, "Delete").click();
  expect(dialogs).toEqual(['Delete "Blog link"?', 'Delete "Empty"?', 'Delete "Docs" and all its contents?']);
  for (const name of ["Blog link", "Empty", "Docs", "Guides"]) {
    await expect(library(page).getByText(name, { exact: true })).toBeVisible();
  }

  // Accepted: a folder goes with its subfolders.
  accept = true;
  await menu(page, "Blog link").click();
  await action(page, "Delete").click();
  await menu(page, "Docs").click();
  await action(page, "Delete").click();
  for (const name of ["Blog link", "Docs", "Guides"]) {
    await expect(library(page).getByText(name, { exact: true })).toBeHidden();
  }
  await expect(library(page).getByText("Docs link")).toBeVisible();
});

test("renaming a folder: Enter, blur, Escape, double-click", async ({ page }) => {
  await page.goto("/");
  await newFolder(page, "Docs");
  const input = library(page).getByRole("textbox", { name: "Folder name" });
  const name = (text: string) => library(page).getByText(text, { exact: true });

  // Double-click renames; blur commits.
  await name("Docs").dblclick();
  await input.fill("Guides");
  await page.getByRole("heading", { name: "URL Explainer" }).click();
  await expect(name("Guides")).toBeVisible();

  // Clicking into the name while renaming doesn't collapse the folder.
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");
  await menu(page, "Docs link").click();
  await action(page, "Move to").click();
  const moveTo = library(page).getByRole("group", { name: "Move to folder" });
  await moveTo.getByRole("button", { name: "Guides" }).click();
  // The menu closes once the move is saved; until then it shows a second "Guides".
  await expect(moveTo).toBeHidden();
  await name("Guides").dblclick();
  await input.click();
  await expect(library(page).getByText("Docs link")).toBeVisible();
  await input.press("Escape");

  // Escape cancels.
  await menu(page, "Guides").click();
  await action(page, "Rename").click();
  await input.fill("Something else");
  await input.press("Escape");
  await expect(name("Guides")).toBeVisible();

  // An empty or unchanged name keeps the old one.
  for (const value of ["   ", "Guides"]) {
    await name("Guides").dblclick();
    await input.fill(value);
    await input.press("Enter");
    await expect(name("Guides")).toBeVisible();
  }
});

test("item menus open, close, and close on a click elsewhere", async ({ page }) => {
  await page.goto("/");
  await newFolder(page, "Docs");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");
  const rename = action(page, "Rename");
  const load = action(page, "Load in editor");

  // The menu button toggles its menu.
  await menu(page, "Docs").click();
  await expect(rename).toBeVisible();
  await menu(page, "Docs").click();
  await expect(rename).toBeHidden();
  await menu(page, "Docs link").click();
  await expect(load).toBeVisible();
  await menu(page, "Docs link").click();
  await expect(load).toBeHidden();

  // A click elsewhere closes it.
  await menu(page, "Docs").click();
  await page.getByRole("heading", { name: "URL Explainer" }).click();
  await expect(rename).toBeHidden();

  // "Move to" opens and closes its folder list.
  await menu(page, "Docs link").click();
  const moveTo = library(page).getByRole("group", { name: "Move to folder" });
  await action(page, "Move to").click();
  await expect(moveTo).toBeVisible();
  await action(page, "Move to").click();
  await expect(moveTo).toBeHidden();

  // A click on the menu's padding neither closes it nor loads the URL.
  await page.getByPlaceholder(URL_INPUT).fill("");
  await load.locator("..").click({ position: { x: 5, y: 2 } });
  await expect(load).toBeVisible();
  await expect(page.getByPlaceholder(URL_INPUT)).toHaveValue("");

  // "Load in editor" loads it.
  await page.getByPlaceholder(URL_INPUT).fill("");
  await load.click();
  await expect(page.getByPlaceholder(URL_INPUT)).toHaveValue("https://example.com/docs");
});

test("a URL can be moved back out of its folder", async ({ page }) => {
  await page.goto("/");
  await newFolder(page, "Docs");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");
  const uncategorized = library(page).getByText("Uncategorized");
  await expect(uncategorized).toBeVisible();

  await menu(page, "Docs link").click();
  await action(page, "Move to").click();
  await library(page).getByRole("group", { name: "Move to folder" }).getByRole("button", { name: "Docs" }).click();
  await expect(uncategorized).toBeHidden();

  await menu(page, "Docs link").click();
  await action(page, "Move to").click();
  await action(page, "No folder").click();
  await expect(uncategorized).toBeVisible();
});

test("a saved URL can be dragged into a folder and back", async ({ page }) => {
  await page.goto("/");
  await newFolder(page, "Docs");
  await newFolder(page, "Blog");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");
  const saved = library(page).getByText("Docs link");
  const folder = (name: string) => library(page).getByText(name, { exact: true });

  // Into Docs, passing over Blog (and across its parts) on the way.
  await saved.hover();
  await page.mouse.down();
  await folder("Blog").hover();
  await menu(page, "Blog").hover();
  await folder("Docs").hover();
  await page.mouse.up();
  await folder("Docs").click();
  await expect(saved).toBeHidden();
  await folder("Docs").click();

  // Back out onto "Uncategorized", shown while another URL is there.
  await parse(page, "example.com/blog");
  await saveToLibrary(page, "Blog link");
  await saved.dragTo(library(page).getByText("Uncategorized"));
  await folder("Docs").click();
  await expect(saved).toBeVisible();
});

test("dragging something else over the Library does nothing", async ({ page }) => {
  await page.goto("/");
  await newFolder(page, "Docs");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");

  // A file or text dragged in from outside: no saved URL is being dragged.
  for (const target of [library(page).getByText("Docs", { exact: true }), library(page).getByText("Uncategorized")]) {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    for (const type of ["dragenter", "dragover", "drop", "dragleave"]) {
      await target.dispatchEvent(type, { dataTransfer });
    }
  }
  await expect(library(page).getByText("Uncategorized")).toBeVisible();
  await expect(library(page).getByText("Docs link")).toBeVisible();
});

test("a single saved URL has its own Export key", async ({ page }) => {
  const copied = await recordClipboard(page);
  await page.clock.install();
  await page.goto("/");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");

  await menu(page, "Docs link").click();
  await action(page, "Export key").click();
  const key = await library(page).getByRole("textbox", { name: "Export key" }).inputValue();

  // Copy, and the button resets after 2 seconds.
  await action(page, "Copy key").click();
  await expect(action(page, "Copied!")).toBeVisible();
  expect(await copied()).toEqual([key]);
  await page.clock.runFor(2_000);
  await expect(action(page, "Copy key")).toBeVisible();

  // A click inside the dialog keeps it; a click outside closes it.
  await library(page).getByText("Paste this key in another browser to import.").click();
  await expect(action(page, "Copy key")).toBeVisible();
  await library(page).locator(".backdrop-blur-sm").click({ position: { x: 5, y: 5 } });
  await expect(action(page, "Copy key")).toBeHidden();

  // It imports as one more uncategorized URL.
  await importKey(page, key);
  await expect(library(page).getByText("Imported 1 URL.")).toBeVisible();
  await expect(library(page).getByText("Docs link")).toHaveCount(2);
});

test("exporting a folder includes its subfolders", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/");
  await newFolder(page, "Docs");
  await menu(page, "Docs").click();
  await action(page, "New subfolder").click();
  await renameFolder(page, "New Folder", "Guides");

  await menu(page, "Docs").click();
  await action(page, "Export key").click();
  const key = await library(page).getByRole("textbox", { name: "Export key" }).inputValue();
  await action(page, "Done").click();
  await menu(page, "Docs").click();
  await action(page, "Delete").click();

  await importKey(page, key);
  await expect(library(page).getByText("Imported 2 folders and 0 URLs.")).toBeVisible();
  await expect(library(page).getByText("Guides", { exact: true })).toBeVisible();
});

test("a bad Export key is refused, and the import can be cancelled", async ({ page }) => {
  await page.goto("/");
  const status = library(page).getByText("Invalid or corrupted key.");

  for (const key of ["not a key", exportKey({ version: 2, exportedAt: 0, directories: [], urls: [] })]) {
    await importKey(page, key);
    await expect(status).toBeVisible();
    await action(page, "Cancel").click();
    await expect(library(page).getByPlaceholder("Paste export key…")).toBeHidden();
  }
  await expect(library(page).getByText("No saved URLs yet.")).toBeVisible();
});

test("an Export key's references to folders it doesn't contain are dropped", async ({ page }) => {
  await page.goto("/");
  // Hand-made: a subfolder and a URL whose folders aren't in the key.
  await importKey(
    page,
    exportKey({
      version: 1,
      exportedAt: 0,
      directories: [{ exportId: "a", parentExportId: "missing", name: "Orphan folder", createdAt: 1 }],
      urls: [
        {
          directoryExportId: "missing",
          title: "Orphan link",
          originalUrl: "https://example.com/",
          segments: [],
          createdAt: 2,
        },
      ],
    }),
  );
  await expect(library(page).getByText("Imported 1 folder and 1 URL.")).toBeVisible();
  // Both land at the top level: the folder as a root folder, the URL uncategorized.
  await expect(library(page).getByText("Orphan folder")).toBeVisible();
  await expect(library(page).getByText("Uncategorized")).toBeVisible();
  await expect(library(page).getByText("Orphan link")).toBeVisible();
});

test("on a phone the Library is a drawer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await parse(page, "example.com/docs");
  await saveToLibrary(page, "Docs link");
  await page.getByPlaceholder(URL_INPUT).fill("");
  const drawer = library(page);
  const open = page.getByRole("button", { name: "Open library" });
  await expect(drawer).not.toBeInViewport();

  // Opened by the button; closed by the backdrop, the close button, or loading a URL.
  await open.click();
  await expect(drawer).toBeInViewport();
  await page.mouse.click(20, 400);
  await expect(drawer).not.toBeInViewport();

  await open.click();
  await drawer.getByRole("button", { name: "Close" }).click();
  await expect(drawer).not.toBeInViewport();

  await open.click();
  await drawer.getByText("Docs link").click();
  await expect(drawer).not.toBeInViewport();
  await expect(page.getByPlaceholder(URL_INPUT)).toHaveValue("https://example.com/docs");
});
