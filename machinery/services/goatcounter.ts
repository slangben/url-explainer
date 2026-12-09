import { jsonApi, required } from "./http.ts";

/**
 * GoatCounter's API, with a read key. `GOATCOUNTER_URL` is the site's address;
 * paths are below /api/v0, e.g. `/stats/hits`.
 */
export function goatcounter(env: NodeJS.ProcessEnv = process.env) {
  const url = (env.GOATCOUNTER_URL || "https://slangben.goatcounter.com").replace(/\/+$/, "");
  return jsonApi("GoatCounter", `${url}/api/v0`, {
    Authorization: `Bearer ${required(env, "GOATCOUNTER_API_KEY")}`,
    // GoatCounter's API refuses requests without it, GETs included.
    "Content-Type": "application/json",
  });
}
