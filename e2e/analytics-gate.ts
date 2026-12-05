import { ANALYTICS_EVENTS, ANALYTICS_PATHS } from "../app/lib/analytics";

/** One GoatCounter beacon, as sent by count.js. */
export interface Beacon {
  path: string;
  title: string;
  referrer: string;
  query: string;
  event: boolean;
  url: string;
}

export function parseBeacon(url: string): Beacon {
  const params = new URL(url).searchParams;
  return {
    path: params.get("p") ?? "",
    title: params.get("t") ?? "",
    referrer: params.get("r") ?? "",
    query: params.get("q") ?? "",
    event: params.get("e") === "true",
    url,
  };
}

const EVENT_NAMES = new Set<string>(Object.values(ANALYTICS_EVENTS));
const PATHS = new Set<string>(ANALYTICS_PATHS);

// A share path that is anything other than a registered format label, i.e.
// encoded share data.
const SHARE_DATA = /\/s\/(?!:(?:v2|legacy|invalid)(?:\/|$|[^\w]))[^\s/?#]+/;

/**
 * The analytics Gate: returns why a beacon is not allowed, or null if it is.
 * Paths and events must be in the registry, and no field may carry encoded
 * share data (a shared URL).
 */
export function beaconViolation(beacon: Beacon): string | null {
  if (beacon.event) {
    if (!EVENT_NAMES.has(beacon.path)) return `unregistered event "${beacon.path}"`;
  } else if (!PATHS.has(beacon.path)) {
    return `unregistered path "${beacon.path}"`;
  }
  for (const [field, value] of Object.entries({
    path: beacon.path,
    title: beacon.title,
    referrer: beacon.referrer,
    query: beacon.query,
  })) {
    if (SHARE_DATA.test(value)) return `${field} carries share data: "${value}"`;
  }
  return null;
}
