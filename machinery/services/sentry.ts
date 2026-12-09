import { jsonApi, required } from "./http.ts";

/**
 * Sentry's API, in its EU region. `SENTRY_URL` is the region's address (as
 * Sentry's own tools use it); paths are below /api/0, e.g.
 * `/projects/{org}/{project}/issues/`.
 */
export function sentry(env: NodeJS.ProcessEnv = process.env) {
  const url = (env.SENTRY_URL || "https://de.sentry.io").replace(/\/+$/, "");
  return jsonApi("Sentry", `${url}/api/0`, {
    Authorization: `Bearer ${required(env, "SENTRY_AUTH_TOKEN")}`,
  });
}
