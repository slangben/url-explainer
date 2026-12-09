import type { ShareLinkFormat } from "./share-link";

/**
 * The analytics registry: every event name and page path URL Explainer may
 * send to GoatCounter. Nothing else may be sent, and no user content (URLs,
 * titles, encoded share data) may ever appear in a path, title or event.
 * The analytics Gate in the e2e suite enforces this.
 *
 * Renaming or removing an event breaks its history: report it in the Weekly
 * report.
 */
export const ANALYTICS_EVENTS = {
  shareUrlClicked: "Share URL clicked",
  shareUrlCopied: "Share URL copied",
  saveUrlClicked: "Save URL clicked",
  saveUrlSaved: "Save URL saved",
  saveUrlCancelled: "Save URL cancelled",
  explainYourOwnUrlClicked: "Explain your own URL clicked",
  sharedUrlCopied: "Shared URL copied",
  sharedUrlCopiedAsMarkdown: "Shared URL copied as Markdown",
  folderCreated: "Folder created",
  urlMoved: "URL moved",
  exportKeyCopied: "Export key copied",
  exportKeyImported: "Export key imported",
  themeToggled: "Theme toggled",
} as const;

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];

/**
 * Every page path that may be reported. The home page counts itself in the
 * browser. Share pages and their OG images are counted by the server (see
 * server-hits), under their Share link format's label, never their data.
 */
export const ANALYTICS_PATHS = [
  "/",
  "/s/:v2",
  "/s/:legacy",
  "/s/:invalid",
  "/s/:v2/og",
  "/s/:legacy/og",
  "/s/:invalid/og",
] as const;

export type AnalyticsPath = (typeof ANALYTICS_PATHS)[number];

/** The path a share page is counted under: its Share link format. */
export function sharePagePath(format: ShareLinkFormat | null): AnalyticsPath {
  return format ? `/s/:${format}` : "/s/:invalid";
}

/** The path a share page's OG image is counted under. */
export function ogImagePath(format: ShareLinkFormat | null): AnalyticsPath {
  return `${sharePagePath(format)}/og` as AnalyticsPath;
}

/**
 * The parts of count.js's `window.goatcounter` the app uses. The root layout
 * creates the object before anything else runs; count.js adds `count` and
 * `bind_events` (together) once it has loaded, which it may never do.
 */
export interface GoatCounter {
  count?: (vars: { path: string; title: string; referrer: string; event?: boolean }) => void;
  bind_events?: () => void;
}

export function goatcounter(): GoatCounter {
  return (window as unknown as { goatcounter: GoatCounter }).goatcounter;
}

/**
 * Sends a registered event once the action it names has happened. For a plain
 * click, a `data-goatcounter-click` attribute is enough. Dropped if count.js
 * hasn't loaded (or is blocked).
 */
export function trackEvent(name: AnalyticsEvent) {
  goatcounter().count?.({ path: name, title: name, referrer: "", event: true });
}
