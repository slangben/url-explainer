import { test, expect } from "./fixtures";
import { SHARE_LINKS } from "./corpus/share-links";
import { EXPORT_KEYS, type LibraryContents } from "./corpus/export-keys";

// The Compatibility corpus: every Share link and Export key in it must keep
// working exactly as it did when it was added. Snapshots are rendered by the
// browser in the pinned Playwright image (see scripts/gates.sh); the tolerance
// is fixed in playwright.config.ts. Update them only for an intended visual
// change: scripts/gates.sh e2e/corpus.spec.ts --update-snapshots

const THEMES = ["light", "dark"] as const;
const VIEWPORTS = {
  desktop: { width: 1280, height: 720 },
  mobile: { width: 390, height: 844 },
};

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

for (const entry of SHARE_LINKS) {
  test.describe(`Share link ${entry.name}`, () => {
    test("shows its URL and descriptions", async ({ page }) => {
      await page.goto(`/s/${entry.data}`);
      await expect(page.getByRole("main").getByText(entry.url, { exact: true })).toBeVisible();
      for (const text of entry.texts) {
        await expect(page.getByRole("main").getByText(text, { exact: true }).first()).toBeVisible();
      }
    });

    for (const theme of THEMES) {
      for (const [device, viewport] of Object.entries(VIEWPORTS)) {
        test(`page snapshot, ${theme}, ${device}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme: theme });
          await page.setViewportSize(viewport);
          await page.goto(`/s/${entry.data}`);
          await expect(page.locator("html")).toHaveClass(theme);
          await expect(page).toHaveScreenshot(`${slug(entry.name)}-${theme}-${device}.png`, { fullPage: true });
        });
      }
    }

    test("OG snapshot", async ({ request }) => {
      const response = await request.get(`/s/${entry.data}/og`);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toBe("image/png");
      expect(await response.body()).toMatchSnapshot(`${slug(entry.name)}-og.png`);
    });
  });
}

for (const entry of EXPORT_KEYS) {
  test(`Export key ${entry.name} imports to its Library`, async ({ page }) => {
    await page.goto("/");
    const library = page.getByRole("complementary");
    await library.getByRole("button", { name: "Import from key" }).click();
    await library.getByPlaceholder("Paste export key…").fill(entry.key);
    await library.getByRole("button", { name: "Import", exact: true }).click();
    await expect(library.getByText(entry.message)).toBeVisible();

    expect(await readLibrary(page)).toEqual(entry.library);
  });
}

/** The Library as stored in IndexedDB, with folders referred to by name. */
async function readLibrary(page: import("@playwright/test").Page): Promise<LibraryContents> {
  const { dirs, urls } = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("url-library");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const all = (store: string) =>
      new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    return { dirs: await all("directories"), urls: await all("savedUrls") };
  });
  const name = (id: unknown) => (id == null ? null : (dirs.find((d) => d.id === id)?.name as string));
  return {
    folders: dirs.map((d) => ({ name: d.name as string, parent: name(d.parentId) })),
    urls: urls.map((u) => ({
      title: u.title as string,
      folder: name(u.directoryId),
      originalUrl: u.originalUrl as string,
      segments: u.segments as LibraryContents["urls"][number]["segments"],
      createdAt: u.createdAt as number,
    })),
  };
}
