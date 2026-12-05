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
} as const;

/** Every page path that may be reported. Share pages report their format label. */
export const ANALYTICS_PATHS = ["/", "/s/:v2", "/s/:legacy", "/s/:invalid"] as const;

export type AnalyticsPath = (typeof ANALYTICS_PATHS)[number];

/** The path a share page reports: its Share link format, never its data. */
export function sharePagePath(format: ShareLinkFormat | null): AnalyticsPath {
  return format ? `/s/:${format}` : "/s/:invalid";
}
