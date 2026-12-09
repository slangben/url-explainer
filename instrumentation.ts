import * as Sentry from "@sentry/nextjs";

// Next calls this once per server runtime: Node.js (pages, route handlers)
// and edge (the OG image route). Both use the same Sentry config.
export async function register() {
  await import("./sentry.server.config");
}

export const onRequestError = Sentry.captureRequestError;
