import * as Sentry from "@sentry/nextjs";
import type { AnalyticsPath } from "./analytics";

/**
 * Counts one Hit on the server, through GoatCounter's count API, where ad
 * blockers can't hide it. Bots count too, on purpose: link previews must keep
 * working, so their fetches are worth seeing.
 *
 * Each Hit carries only its registered path: no IP, user agent or referrer,
 * and a fresh random session, so no two Hits can be linked (no_sessions).
 *
 * Configured by server-only environment variables:
 * - GOATCOUNTER_URL: the site's base address (the e2e suite points it at a
 *   local fake);
 * - GOATCOUNTER_COUNT_TOKEN: an API key that may only count.
 *
 * A 404 is sent once more: GoatCounter can answer it to a valid API key's first
 * request in 24 hours, while checking the key and so before counting the Hit
 * (https://github.com/arp242/goatcounter/issues/925).
 *
 * Call it after responding (Next's after()). It never throws: a failure,
 * missing configuration included, is reported to Sentry.
 */
export async function countHit(path: AnalyticsPath): Promise<void> {
  const send = () =>
    fetch(new URL("/api/v0/count", process.env.GOATCOUNTER_URL), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GOATCOUNTER_COUNT_TOKEN}`,
      },
      body: JSON.stringify({
        no_sessions: true,
        hits: [{ path, title: path, session: crypto.randomUUID() }],
      }),
    });
  try {
    let response = await send();
    if (response.status === 404) response = await send();
    if (!response.ok) throw new Error(`GoatCounter's count API answered ${response.status}`);
  } catch (error) {
    Sentry.captureException(error);
  }
}
