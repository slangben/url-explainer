// Share links carry the shared URL inside their path (/s/<data>), and shared
// URLs may contain private tokens. Nothing sent to Sentry may contain them, so
// every event, transaction, log and replay event is scrubbed before sending.

// A share path at the start of a string, after whitespace or a quote, or right
// after a URL's host: "/s/<data>" → "/s/[data]". Already-scrubbed paths and
// other "/s/" segments deeper in a path are left alone.
const SHARE_PATH = /(^|[\s"'(=]|\/\/[^/\s"']+)\/s\/(?!\[data\])[^\s/?#"'<>]+/g;

/** Replace share data in one string. */
export function scrubShareString(value: string): string {
  return value.replace(SHARE_PATH, "$1/s/[data]");
}

/**
 * Replace share data in every string of `target`, however deeply nested,
 * mutating it. Walks only plain objects and arrays, tolerates cycles, and
 * skips SDK-internal state.
 */
export function scrubShareDataInPlace(target: object, seen = new WeakSet<object>()): void {
  if (seen.has(target)) return;
  seen.add(target);
  const entries: [string | number, unknown][] = Array.isArray(target)
    ? target.map((v, i) => [i, v])
    : Object.entries(target);
  for (const [key, value] of entries) {
    // SDK-internal state (scopes, spans): never sent as-is, and cyclic.
    if (key === "sdkProcessingMetadata") continue;
    if (typeof value === "string") {
      (target as Record<string | number, unknown>)[key] = scrubShareString(value);
    } else if (Array.isArray(value) || isPlainObject(value)) {
      scrubShareDataInPlace(value as object, seen);
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Options shared by every Sentry.init: no personal data, and no share data.
 * Spread into each runtime's config.
 */
export const sentryPrivacyOptions = {
  // No IP addresses, cookies or user data; Sentry won't infer the IP either.
  sendDefaultPii: false,
  beforeSend: scrubbed,
  beforeSendTransaction: scrubbed,
  beforeSendLog: scrubbed,
  beforeBreadcrumb: scrubbed,
};

/** A Sentry hook that scrubs what it's given and passes it on. */
export function scrubbed<T extends object>(item: T): T {
  scrubShareDataInPlace(item);
  return item;
}
