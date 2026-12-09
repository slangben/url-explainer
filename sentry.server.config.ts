// Sentry on the server: the Node.js runtime and the edge runtime (OG images) alike. https://docs.sentry.io/platforms/javascript/guides/nextjs/
//
// Privacy: no personal data and no share data (see sentry-scrub).
// SENTRY_ENABLED=false switches it off (the e2e suite does, so test runs never
// report to production Sentry).

import * as Sentry from "@sentry/nextjs";
import { sentryPrivacyOptions } from "./app/lib/sentry-scrub";

Sentry.init({
  dsn: "https://f17878758d9602610ea151feb27b3e9e@o4511082885480448.ingest.de.sentry.io/4511082887446608",
  enabled: process.env.SENTRY_ENABLED !== "false",

  tracesSampleRate: 1,
  enableLogs: true,

  ...sentryPrivacyOptions,
});
