import { jsonApi, required } from "./http.ts";

/** Netlify's API. Paths are below /api/v1, e.g. `/sites/{site_id}/deploys`. */
export function netlify(env: NodeJS.ProcessEnv = process.env) {
  return jsonApi("Netlify", env.NETLIFY_API_URL || "https://api.netlify.com/api/v1", {
    Authorization: `Bearer ${required(env, "NETLIFY_AUTH_TOKEN")}`,
  });
}
