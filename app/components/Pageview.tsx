"use client";

import { useEffect } from "react";
import type { AnalyticsPath } from "../lib/analytics";

interface GoatCounter {
  count?: (vars: { path: string; title: string; referrer: string }) => void;
  bind_events?: () => void;
}

/**
 * Counts one pageview under a registered path, and binds click events.
 *
 * GoatCounter's automatic counting is off (see the root layout), because it
 * would report the real path, the page title and the referrer, which on share
 * pages all carry the shared URL. Pages count themselves instead, with a
 * registered path, the same value as title, and no same-site referrer.
 */
export default function Pageview({ path }: { path: AnalyticsPath }) {
  useEffect(() => {
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;

    const send = () => {
      const gc = (window as unknown as { goatcounter?: GoatCounter }).goatcounter;
      if (!gc?.count || !gc.bind_events) {
        // count.js loads async (and may be blocked); give up after ~10s.
        if (++tries < 100) timer = setTimeout(send, 100);
        return;
      }
      gc.count({ path, title: path, referrer: externalReferrer() });
      gc.bind_events();
    };

    send();
    return () => clearTimeout(timer);
  }, [path]);

  return null;
}

/** The referrer, unless it's this site: our own URLs can be share pages. */
function externalReferrer(): string {
  if (!document.referrer) return "";
  try {
    return new URL(document.referrer).origin === window.location.origin ? "" : document.referrer;
  } catch {
    return "";
  }
}
