import type { Page } from "@playwright/test";
import { ANALYTICS_EVENTS, type AnalyticsEvent } from "../app/lib/analytics";
import type { Beacon } from "./analytics-gate";
import { test, expect } from "./fixtures";
import { requiredFlow, requiredFlowViolations, REQUIRED_FLOWS, REQUIRED_FLOW_PREFIX } from "./required-flows";

// One test per Required flow (see required-flows.ts). Renaming or removing one
// fails the Gate.

const URL_INPUT = "example.com/path?key=value#section";

async function parse(page: Page, url: string) {
  await page.getByPlaceholder(URL_INPUT).fill(url);
  await page.getByRole("button", { name: "Parse" }).click();
}

async function saveToLibrary(page: Page, title: string) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByPlaceholder("Title").fill(title);
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(library(page).getByText(title)).toBeVisible();
}

const library = (page: Page) => page.getByRole("complementary");

/** Rename the Library folder currently called `from`. */
async function renameFolder(page: Page, from: string, to: string) {
  await library(page).getByRole("button", { name: `Actions for ${from}` }).click();
  await library(page).getByRole("button", { name: "Rename" }).click();
  const input = library(page).getByRole("textbox", { name: "Folder name" });
  await input.fill(to);
  await input.press("Enter");
  await expect(library(page).getByText(to, { exact: true })).toBeVisible();
}

/** Expect `name`'s beacon to have been sent exactly `times` times (it's intercepted, never sent). */
async function expectEvent(beacons: Beacon[], name: AnalyticsEvent, times = 1) {
  await expect
    .poll(() => beacons.filter((b) => b.event && b.path === name).length, { message: `"${name}" beacons` })
    .toBe(times);
}

/** Record clipboard writes instead of touching the real clipboard. */
async function recordClipboard(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { copied: string[] };
    w.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => void w.copied.push(text) },
    });
  });
  return () => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
}

test(requiredFlow("annotate a URL"), async ({ page }) => {
  await page.goto("/");
  await parse(page, "example.com/docs?lang=en#install");

  // Every part of the URL gets its own segment, ready for a description.
  const descriptions = page.getByPlaceholder("Add a description…");
  await expect(descriptions).toHaveCount(3);
  await expect(page.getByRole("textbox", { name: "Path value" })).toHaveValue("docs");
  await expect(page.getByRole("textbox", { name: "Param name" })).toHaveValue("lang");
  await expect(page.getByRole("textbox", { name: "Fragment value" })).toHaveValue("install");

  await descriptions.nth(0).fill("The docs section");
  await descriptions.nth(1).fill("Language of the docs");
  await expect(descriptions.nth(0)).toHaveValue("The docs section");
  await expect(descriptions.nth(1)).toHaveValue("Language of the docs");
});

test(requiredFlow("save it to the Library"), async ({ page }) => {
  await page.goto("/");
  const urlInput = page.getByPlaceholder(URL_INPUT);

  await parse(page, "example.com/docs?lang=en");
  await page.getByPlaceholder("Add a description…").first().fill("The docs section");
  await saveToLibrary(page, "Docs link");

  await parse(page, "example.com/blog#latest");
  await saveToLibrary(page, "Blog link");

  // Loading each saved URL replaces the editor's contents, annotations included.
  await library(page).getByText("Docs link").click();
  await expect(urlInput).toHaveValue("https://example.com/docs?lang=en");
  await expect(page.getByPlaceholder("Add a description…").first()).toHaveValue("The docs section");

  await library(page).getByText("Blog link").click();
  await expect(urlInput).toHaveValue("https://example.com/blog#latest");

  // The Library survives a reload.
  await page.reload();
  await expect(library(page).getByText("Docs link")).toBeVisible();
  await expect(library(page).getByText("Blog link")).toBeVisible();
});

test(requiredFlow("folders: create, nest, move"), async ({ page, beacons }) => {
  await page.goto("/");

  // Create a folder, and a subfolder inside it.
  await library(page).getByRole("button", { name: "New folder" }).click();
  await renameFolder(page, "New Folder", "Docs");
  await library(page).getByRole("button", { name: "Actions for Docs" }).click();
  await library(page).getByRole("button", { name: "New subfolder" }).click();
  await renameFolder(page, "New Folder", "Guides");
  await expectEvent(beacons, ANALYTICS_EVENTS.folderCreated, 2);

  // Move a saved URL into the subfolder.
  await parse(page, "example.com/docs/start");
  await saveToLibrary(page, "Getting started");
  await library(page).getByRole("button", { name: "Actions for Getting started" }).click();
  await library(page).getByRole("button", { name: "Move to" }).click();
  await library(page).getByRole("group", { name: "Move to folder" }).getByRole("button", { name: "Guides" }).click();
  await expectEvent(beacons, ANALYTICS_EVENTS.urlMoved);

  // After a reload, collapsing Docs hides both the subfolder and the URL...
  await page.reload();
  const guides = library(page).getByText("Guides", { exact: true });
  const saved = library(page).getByText("Getting started");
  await expect(guides).toBeVisible();
  await expect(saved).toBeVisible();
  await library(page).getByText("Docs", { exact: true }).click();
  await expect(guides).toBeHidden();
  await expect(saved).toBeHidden();

  // ...and collapsing Guides hides only the URL.
  await library(page).getByText("Docs", { exact: true }).click();
  await guides.click();
  await expect(guides).toBeVisible();
  await expect(saved).toBeHidden();
});

test(requiredFlow("Export key out and back in"), async ({ page, beacons }) => {
  page.on("dialog", (dialog) => dialog.accept());
  const copied = await recordClipboard(page);
  await page.goto("/");

  await library(page).getByRole("button", { name: "New folder" }).click();
  await renameFolder(page, "New Folder", "Work");
  await parse(page, "example.com/report?q=1");
  await page.getByPlaceholder("Add a description…").first().fill("The quarterly report");
  await saveToLibrary(page, "Report");
  await library(page).getByRole("button", { name: "Actions for Report" }).click();
  await library(page).getByRole("button", { name: "Move to" }).click();
  await library(page).getByRole("group", { name: "Move to folder" }).getByRole("button", { name: "Work" }).click();

  // Export the folder, then delete it.
  await library(page).getByRole("button", { name: "Actions for Work" }).click();
  await library(page).getByRole("button", { name: "Export key" }).click();
  const key = await library(page).getByRole("textbox", { name: "Export key" }).inputValue();
  expect(key.length).toBeGreaterThan(20);
  await library(page).getByRole("button", { name: "Copy key" }).click();
  expect(await copied()).toEqual([key]);
  await expectEvent(beacons, ANALYTICS_EVENTS.exportKeyCopied);
  await library(page).getByRole("button", { name: "Done" }).click();
  await library(page).getByRole("button", { name: "Actions for Work" }).click();
  await library(page).getByRole("button", { name: "Delete" }).click();
  await expect(library(page).getByText("No saved URLs yet.")).toBeVisible();

  // Import it back: the folder, its URL and the annotations return.
  await library(page).getByRole("button", { name: "Import from key" }).click();
  await library(page).getByPlaceholder("Paste export key…").fill(key);
  await library(page).getByRole("button", { name: "Import", exact: true }).click();
  await expect(library(page).getByText("Imported 1 folder and 1 URL.")).toBeVisible();
  await expectEvent(beacons, ANALYTICS_EVENTS.exportKeyImported);
  await expect(library(page).getByText("Work", { exact: true })).toBeVisible();
  await library(page).getByText("Report").click();
  await expect(page.getByPlaceholder(URL_INPUT)).toHaveValue("https://example.com/report?q=1");
  await expect(page.getByPlaceholder("Add a description…").first()).toHaveValue("The quarterly report");
});

test(requiredFlow("create a Share link and open it"), async ({ page }) => {
  await page.goto("/");
  await parse(page, "example.com/docs?lang=en");
  await page.getByPlaceholder("Add a description…").first().fill("The docs section");
  await page.getByRole("button", { name: "Share" }).click();

  const link = await page.getByRole("textbox", { name: "Shareable link" }).inputValue();
  expect(link).toMatch(/\/s\/[A-Za-z0-9_-]+$/);

  await page.goto(link);
  await expect(page.getByText("https://example.com/docs?lang=en")).toBeVisible();
  await expect(page.getByText("The docs section")).toBeVisible();
});

test(requiredFlow("copy button"), async ({ page }) => {
  const copied = await recordClipboard(page);
  const url = "https://example.com/docs?lang=en";
  const v2 = Buffer.from(
    JSON.stringify({
      v: 2,
      url,
      segments: [{ id: "1", type: "search-param", label: "Param", value: "lang=en", description: "Language" }],
    }),
  ).toString("base64url");
  await page.goto(`/s/${v2}`);

  // The icon button copies the URL itself...
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied!" })).toBeVisible();
  // ...and "Copy as Markdown" copies the annotated breakdown.
  await page.getByRole("button", { name: "Copy as Markdown" }).click();

  expect(await copied()).toEqual([url, `# ${url}\n\n| Segment | Value | Description |\n|---------|-------|-------------|\n| Param | \`lang\` = \`en\` | Language |`]);
});

test(requiredFlow("theme toggle"), async ({ page, beacons }) => {
  await page.goto("/");
  const html = page.locator("html");
  const toggle = page.getByTitle(/Switch to (dark|light) mode/);
  const startDark = (await html.getAttribute("class"))?.includes("dark") ?? false;

  await toggle.click();
  await expect(html).toHaveClass(startDark ? /light/ : /dark/);
  await expect(toggle).toHaveAttribute("title", startDark ? "Switch to dark mode" : "Switch to light mode");
  await expectEvent(beacons, ANALYTICS_EVENTS.themeToggled);

  // The choice survives a reload.
  await page.reload();
  await expect(html).toHaveClass(startDark ? /light/ : /dark/);
});

test(requiredFlow("a malformed Share link shows the fallback"), async ({ page, request }) => {
  const v2 = Buffer.from(
    JSON.stringify({ v: 2, url: "https://example.com/docs?lang=en", segments: [] }),
  ).toString("base64url");
  const malformed = [
    "!!!!", // not base64
    v2.slice(0, 30), // a link cut short when copied
    Buffer.from('{"v":2,"url":').toString("base64url"), // corrupted JSON
  ];
  // (A malformed percent-escape never reaches the app: the CDN answers 400.)

  for (const data of malformed) {
    const response = await page.goto(`/s/${data}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByText("Invalid or corrupted share link.")).toBeVisible();
    await expect(page).toHaveTitle("URL Explainer");

    const og = await request.get(`/s/${data}/og`);
    expect(og.status()).toBe(200);
    expect(og.headers()["content-type"]).toBe("image/png");
  }
});

test(requiredFlow("IndexedDB unavailable is handled"), async ({ page }) => {
  // Some browsers (private modes, locked-down profiles) have no IndexedDB.
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined });
  });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto("/");

  // The Library says why it's unavailable, and saving is offered nowhere.
  await expect(library(page).getByText("The Library isn't available in this browser.")).toBeVisible();
  await parse(page, "example.com/docs?lang=en");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  // Everything else still works: annotate and share.
  await page.getByPlaceholder("Add a description…").first().fill("The docs section");
  await page.getByRole("button", { name: "Share" }).click();
  await expect(page.getByRole("textbox", { name: "Shareable link" })).toHaveValue(/\/s\//);
  expect(errors).toEqual([]);
});

test.describe("the Required flows Gate", () => {
  const passing = REQUIRED_FLOWS.map((flow) => ({
    title: `${REQUIRED_FLOW_PREFIX}${flow}`,
    status: "passed",
    expectedToPass: true,
    retries: 0,
  }));

  test("accepts a passing, retry-free test for every flow", () => {
    expect(requiredFlowViolations(passing)).toEqual([]);
  });

  test("fails when a flow's test is removed or renamed", () => {
    const renamed = passing.map((t, i) => (i === 0 ? { ...t, title: "annotate a URL (renamed)" } : t));
    expect(requiredFlowViolations(renamed)).toEqual([
      '"annotate a URL" has no test titled "Required flow: annotate a URL"',
    ]);
    expect(requiredFlowViolations(passing.slice(1))).toHaveLength(1);
  });

  test("fails when a flow's test fails, is skipped, or is expected to fail", () => {
    for (const change of [{ status: "failed" }, { status: "skipped" }, { expectedToPass: false }]) {
      const tests = passing.map((t, i) => (i === 3 ? { ...t, ...change } : t));
      expect(requiredFlowViolations(tests)).toHaveLength(1);
    }
  });

  test("fails when a flow's test may be retried", () => {
    const tests = passing.map((t, i) => (i === 5 ? { ...t, retries: 2 } : t));
    expect(requiredFlowViolations(tests)).toEqual(['"copy button" must run with zero retries']);
  });
});
