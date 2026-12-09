"use client";

import { useEffect } from "react";
import { goatcounter, type AnalyticsPath } from "../lib/analytics";

/**
 * Binds click events, and counts one pageview under `path`, unless it's null:
 * share pages are counted by the server (see server-hits).
 *
 * GoatCounter's automatic counting is off (see the root layout), because it
 * would report the real path, the page title and the referrer, which on share
 * pages all carry the shared URL. Pages count themselves instead, with a
 * registered path, the same value as title, and no same-site referrer.
 */
export default function Pageview({ path }: { path: AnalyticsPath | null }) {
  useEffect(() => {
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;

    const send = () => {
      const gc = goatcounter();
      if (!gc.count) {
        // count.js loads async (and may be blocked); give up after ~10s.
        if (++tries < 100) timer = setTimeout(send, 100);
        return;
      }
      if (path) gc.count({ path, title: path, referrer: externalReferrer() });
      gc.bind_events!();
    };

    send();
    return () => clearTimeout(timer);
  }, [path]);

  return null;
}

/** The referrer, unless it's this site: our own URLs can be share pages. */
function externalReferrer(): string {
  // document.referrer is either empty or an absolute URL.
  if (!document.referrer) return "";
  return new URL(document.referrer).origin === window.location.origin ? "" : document.referrer;
}
