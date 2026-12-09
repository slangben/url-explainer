/**
 * The smoke checks a deploy must pass, against the site or one deploy's
 * permalink, each request with a cache-busting query:
 * - the home page returns 200;
 * - for one corpus Share link per format, the share page returns 200 with
 *   its expected text, and its OG image returns 200 as image/png;
 * - /robots.txt and /sitemap.xml return 200;
 * - /api/version reports the expected commit.
 * A failed check is retried (a CDN can take a moment to switch over).
 */
import { setTimeout as sleep } from "node:timers/promises";

export interface SmokeLink {
  name: string;
  data: string;
  /** Text the share page must show. */
  text: string;
}

export interface SmokeOptions {
  links: SmokeLink[];
  attempts: number;
  retrySeconds: number;
  requestTimeoutSeconds: number;
}

/** The checks that failed (empty when the deploy passes). */
export async function smokeCheck(baseUrl: string, expectedSha: string, options: SmokeOptions): Promise<string[]> {
  const base = baseUrl.replace(/\/+$/, "");
  const checks: { name: string; run: () => Promise<string | null> }[] = [
    { name: "home page", run: () => expectPage(`${base}/`, options) },
    ...options.links.flatMap((link) => [
      { name: `share page (${link.name})`, run: () => expectPage(`${base}/s/${link.data}`, options, link.text) },
      { name: `OG image (${link.name})`, run: () => expectImage(`${base}/s/${link.data}/og`, options) },
    ]),
    { name: "robots.txt", run: () => expectPage(`${base}/robots.txt`, options) },
    { name: "sitemap.xml", run: () => expectPage(`${base}/sitemap.xml`, options) },
    { name: "/api/version", run: () => expectVersion(`${base}/api/version`, expectedSha, options) },
  ];

  const failures: string[] = [];
  for (const check of checks) {
    let problem: string | null = null;
    for (let attempt = 1; attempt <= options.attempts; attempt++) {
      problem = await check.run().catch((error: unknown) => `request failed (${error instanceof Error ? error.message : error})`);
      if (!problem) break;
      if (attempt < options.attempts) await sleep(options.retrySeconds * 1000);
    }
    if (problem) failures.push(`${check.name}: ${problem}`);
  }
  return failures;
}

function get(url: string, { requestTimeoutSeconds }: SmokeOptions) {
  const busted = new URL(url);
  busted.searchParams.set("smoke", `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  return fetch(busted, { signal: AbortSignal.timeout(requestTimeoutSeconds * 1000), redirect: "follow" });
}

async function expectPage(url: string, options: SmokeOptions, text?: string): Promise<string | null> {
  const response = await get(url, options);
  if (response.status !== 200) return `answered ${response.status}`;
  if (text !== undefined && !decodeEntities(await response.text()).includes(text)) return `doesn't show "${text}"`;
  return null;
}

async function expectImage(url: string, options: SmokeOptions): Promise<string | null> {
  const response = await get(url, options);
  if (response.status !== 200) return `answered ${response.status}`;
  const type = response.headers.get("content-type") ?? "";
  if (!type.startsWith("image/png")) return `is ${type || "untyped"}, not image/png`;
  return null;
}

async function expectVersion(url: string, sha: string, options: SmokeOptions): Promise<string | null> {
  const response = await get(url, options);
  if (response.status !== 200) return `answered ${response.status}`;
  const { commit } = (await response.json().catch(() => ({}))) as { commit?: string };
  return commit === sha ? null : `reports ${commit ?? "no commit"}, expected ${sha}`;
}

function decodeEntities(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
