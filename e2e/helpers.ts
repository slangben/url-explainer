import type { Page } from "@playwright/test";
import type { AnalyticsEvent } from "../app/lib/analytics";
import type { Beacon } from "./analytics-gate";
import { expect } from "./fixtures";

// Steps shared by the e2e specs, in the app's own words.

export const URL_INPUT = "example.com/path?key=value#section";

export async function parse(page: Page, url: string) {
  await page.getByPlaceholder(URL_INPUT).fill(url);
  await page.getByRole("button", { name: "Parse" }).click();
}

export async function saveToLibrary(page: Page, title: string) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByPlaceholder("Title").fill(title);
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(library(page).getByText(title)).toBeVisible();
}

export const library = (page: Page) => page.getByRole("complementary");

/** Rename the Library folder currently called `from`. */
export async function renameFolder(page: Page, from: string, to: string) {
  await library(page).getByRole("button", { name: `Actions for ${from}` }).click();
  await library(page).getByRole("button", { name: "Rename" }).click();
  const input = library(page).getByRole("textbox", { name: "Folder name" });
  await input.fill(to);
  await input.press("Enter");
  await expect(library(page).getByText(to, { exact: true })).toBeVisible();
}

/** Expect `name`'s beacon to have been sent exactly `times` times (it's intercepted, never sent). */
export async function expectEvent(beacons: Beacon[], name: AnalyticsEvent, times = 1) {
  await expect
    .poll(() => beacons.filter((b) => b.event && b.path === name).length, { message: `"${name}" beacons` })
    .toBe(times);
}

/** Record clipboard writes instead of touching the real clipboard. */
export async function recordClipboard(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { copied: string[] };
    w.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => void w.copied.push(text) },
    });
  });
  return () => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
}
