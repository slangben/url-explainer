// Share links carry the shared URL inside their path (/s/<data>), and shared
// URLs may contain private tokens. Nothing sent to Sentry may contain them, so
// every event, transaction, log and replay event is scrubbed before sending.

// A share path at the start of a string, after whitespace or a quote, or right
// after a URL's host: "/s/<data>" → "/s/[data]". Already-scrubbed paths and
// other "/s/" segments deeper in a path are left alone.
const SHARE_PATH = /(^|[\s"'(=]|\/\/[^/\s"']+)\/s\/(?!\[data\])[^\s/?#"'<>]+/g;

function scrubString(value: string): string {
  return value.replace(SHARE_PATH, "$1/s/[data]");
}

/** Return a copy of `value` with share data replaced in every string, however deeply nested. */
export function scrubShareData<T>(value: T): T {
  if (typeof value === "string") return scrubString(value) as T;
  if (Array.isArray(value)) return value.map(scrubShareData) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) out[key] = scrubShareData(v);
    return out as T;
  }
  return value;
}

/**
 * Replace share data in every string of `target`, mutating it. For Sentry
 * hooks whose return value is ignored, such as `postprocessEvent`, which is
 * the only hook replay events (with their `urls` list) pass through.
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
      (target as Record<string | number, unknown>)[key] = scrubString(value);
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
  beforeSend: <T>(event: T) => scrubShareData(event),
  beforeSendTransaction: <T>(event: T) => scrubShareData(event),
  beforeSendLog: <T>(log: T) => scrubShareData(log),
  beforeBreadcrumb: <T>(breadcrumb: T) => scrubShareData(breadcrumb),
};
