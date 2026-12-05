// Sentry in the browser. https://docs.sentry.io/platforms/javascript/guides/nextjs/
//
// Privacy: no personal data, no share data (see sentry-scrub), and session
// replay only when an error happens, with all text and media masked.

import * as Sentry from "@sentry/nextjs";
import { scrubShareData, scrubShareDataInPlace, sentryPrivacyOptions } from "./app/lib/sentry-scrub";

Sentry.init({
  dsn: "https://f17878758d9602610ea151feb27b3e9e@o4511082885480448.ingest.de.sentry.io/4511082887446608",

  integrations: [
    Sentry.replayIntegration({
      maskAllText: true,
      blockAllMedia: true,
      beforeAddRecordingEvent: (event) => scrubShareData(event),
    }),
  ],

  tracesSampleRate: 1,
  enableLogs: true,

  // Replay is recorded only for sessions with an error, never otherwise.
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1.0,

  ...sentryPrivacyOptions,
});

// Replay events skip beforeSend; this hook sees them (and every other event).
Sentry.getClient()?.on("postprocessEvent", (event) => scrubShareDataInPlace(event));

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
