// Share links carry the shared URL inside their path (/s/<data>), and shared
// URLs may contain private tokens. Nothing sent to Sentry may contain them, so
// every event, span, log and replay event is scrubbed before sending.

import type { ExhaustiveDataCollection } from "@sentry/core";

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
 * What the SDK may collect: as little as it allows. Every key is spelled out
 * (ExhaustiveDataCollection), so an SDK update that adds a category fails the
 * typecheck until someone decides on it; an omitted key would default to on.
 */
const dataCollection = {
  // No user data; Sentry won't infer the IP address or user agent either.
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  // Query strings may hold tokens.
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/**
 * Options shared by every Sentry.init: no personal data, and no share data.
 * Spread into each runtime's config.
 */
export const sentryPrivacyOptions = {
  dataCollection,
  beforeSend: scrubbed,
  // Spans are streamed (no transactions since SDK 11); this sees each one.
  beforeSendSpan: scrubbed,
  beforeSendLog: scrubbed,
  beforeBreadcrumb: scrubbed,
};

/** A Sentry hook that scrubs what it's given and passes it on. */
export function scrubbed<T extends object>(item: T): T {
  scrubShareDataInPlace(item);
  return item;
}
