import { execFileSync } from "node:child_process";
import { jsonApi } from "./http.ts";

/**
 * GitHub's REST API, as the account `gh` is logged in with (or `GH_TOKEN`).
 * Paths are absolute, e.g. `/repos/{owner}/{repo}/issues`.
 */
export function github(env: NodeJS.ProcessEnv = process.env) {
  const token = env.GH_TOKEN || execFileSync("gh", ["auth", "token"], { env, encoding: "utf8" }).trim();
  return jsonApi("GitHub", env.GITHUB_API_URL || "https://api.github.com", {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  });
}
