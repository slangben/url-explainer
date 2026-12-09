/**
 * The SEO pass that opens every Improve run: a plain-script look at how the
 * site does in search, written as Markdown for the run's prompt and kept in
 * the state directory for the Weekly report. Each section that can't be
 * gathered says why, and the rest go on.
 *
 * - Lighthouse SEO and performance, and Core Web Vitals (field data), from
 *   PageSpeed Insights;
 * - structured data (JSON-LD) on the pages;
 * - Search Console: queries and pages with many impressions but a low CTR;
 * - index coverage: the sitemaps Search Console knows, and URL Inspection
 *   of each URL in the site's sitemap.
 */
import { pageSpeed, type PageSpeedResult } from "../services/pagespeed.ts";
import { searchConsole } from "../services/search-console.ts";

export interface SeoConfig {
  siteUrl: string;
  /** The Search Console property, e.g. sc-domain:url-explainer.com. */
  searchConsoleSite: string;
  /** Paths to run Lighthouse on and check for structured data. */
  pages: string[];
  days: number;
  minImpressions: number;
  maxCtr: number;
  rows: number;
  inspectUrls: number;
}

type Section = { title: string; body: () => Promise<string> };

export async function seoPass(env: NodeJS.ProcessEnv, config: SeoConfig, now = new Date()): Promise<string> {
  const site = config.siteUrl.replace(/\/+$/, "");
  const pages = config.pages.map((path) => `${site}${path}`);
  const sections: Section[] = [
    { title: "Lighthouse and Core Web Vitals", body: () => lighthouse(env, pages) },
    { title: "Structured data", body: () => structuredData(pages) },
    { title: "Search Console: low CTR", body: () => lowCtr(env, config, now) },
    { title: "Index coverage and URL Inspection", body: () => indexCoverage(env, config, site) },
  ];
  const parts = [`# SEO pass, ${now.toISOString().slice(0, 10)}`, `Site: ${site}`];
  for (const section of sections) {
    let body: string;
    try {
      body = await section.body();
    } catch (error) {
      body = `_Unavailable: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}_`;
    }
    parts.push(`## ${section.title}\n\n${body}`);
  }
  return parts.join("\n\n") + "\n";
}

async function lighthouse(env: NodeJS.ProcessEnv, pages: string[]): Promise<string> {
  const psi = pageSpeed(env);
  const lines: string[] = [];
  for (const page of pages) {
    const result = await psi.run(page);
    const categories = result.lighthouseResult?.categories ?? {};
    const score = (id: string) => (categories[id]?.score == null ? "?" : Math.round(categories[id].score! * 100));
    lines.push(`### ${page}`, `- SEO ${score("seo")}, performance ${score("performance")} (mobile)`);
    const failing = Object.entries(result.lighthouseResult?.audits ?? {})
      .filter(([, a]) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode !== "informative" && a.scoreDisplayMode !== "notApplicable")
      .slice(0, 15)
      .map(([id, a]) => `  - ${a.title} (\`${id}\`${a.displayValue ? `, ${a.displayValue}` : ""})`);
    if (failing.length) lines.push("- Audits below 90:", ...failing);
    lines.push(`- Core Web Vitals: ${vitals(result)}`);
  }
  return lines.join("\n");
}

function vitals(result: PageSpeedResult): string {
  const field = result.loadingExperience?.metrics ? result.loadingExperience : result.originLoadingExperience;
  if (!field?.metrics) return "no field data yet (too little Chrome traffic)";
  const names: Record<string, string> = {
    LARGEST_CONTENTFUL_PAINT_MS: "LCP",
    INTERACTION_TO_NEXT_PAINT: "INP",
    CUMULATIVE_LAYOUT_SHIFT_SCORE: "CLS",
  };
  const parts = Object.entries(names)
    .filter(([key]) => field.metrics![key])
    .map(([key, name]) => `${name} ${field.metrics![key].percentile} (${field.metrics![key].category})`);
  return `${field === result.originLoadingExperience ? "origin-wide " : ""}${field.overall_category ?? "?"}: ${parts.join(", ")}`;
}

async function structuredData(pages: string[]): Promise<string> {
  const lines: string[] = [];
  for (const page of pages) {
    const response = await fetch(page, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      lines.push(`- ${page}: answered ${response.status}`);
      continue;
    }
    const html = await response.text();
    const blocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    if (!blocks.length) {
      lines.push(`- ${page}: none`);
      continue;
    }
    const found = blocks.map((block) => {
      try {
        const data = JSON.parse(block) as unknown;
        const items = Array.isArray(data) ? data : [data];
        return items.map((item) => (item as { "@type"?: string })["@type"] ?? "no @type").join(", ");
      } catch {
        return "invalid JSON";
      }
    });
    lines.push(`- ${page}: ${found.join("; ")}`);
  }
  return lines.join("\n");
}

async function lowCtr(env: NodeJS.ProcessEnv, config: SeoConfig, now: Date): Promise<string> {
  const api = searchConsole(env);
  const end = new Date(now.getTime() - 3 * 86_400_000); // Search Console data lags by a few days.
  const start = new Date(end.getTime() - config.days * 86_400_000);
  type Row = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };
  const query = (dimension: string) =>
    api.post<{ rows?: Row[] }>(`/sites/${encodeURIComponent(config.searchConsoleSite)}/searchAnalytics/query`, {
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
      dimensions: [dimension],
      rowLimit: 1000,
    });
  const lines = [`${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)}; at least ${config.minImpressions} impressions and a CTR under ${config.maxCtr * 100}%.`];
  for (const [dimension, label, column] of [
    ["query", "Queries", "Query"],
    ["page", "Pages", "Page"],
  ]) {
    const rows = (await query(dimension)).rows ?? [];
    const total = rows.reduce((sum, r) => ({ clicks: sum.clicks + r.clicks, impressions: sum.impressions + r.impressions }), { clicks: 0, impressions: 0 });
    const low = rows
      .filter((r) => r.impressions >= config.minImpressions && r.ctr < config.maxCtr)
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, config.rows);
    lines.push(`\n### ${label} (${rows.length} in all, ${total.clicks} clicks, ${total.impressions} impressions)`);
    lines.push(
      low.length
        ? [`| ${column} | Impressions | Clicks | CTR | Position |`, "|---|---|---|---|---|", ...low.map((r) => `| ${r.keys[0]} | ${r.impressions} | ${r.clicks} | ${(r.ctr * 100).toFixed(1)}% | ${r.position.toFixed(1)} |`)].join("\n")
        : "None.",
    );
  }
  return lines.join("\n");
}

async function indexCoverage(env: NodeJS.ProcessEnv, config: SeoConfig, site: string): Promise<string> {
  const api = searchConsole(env);
  const property = encodeURIComponent(config.searchConsoleSite);
  type Sitemap = { path: string; lastDownloaded?: string; errors?: string; warnings?: string; contents?: { type: string; submitted?: string }[] };
  const { sitemap = [] } = await api.get<{ sitemap?: Sitemap[] }>(`/sites/${property}/sitemaps`);
  const lines = [
    "### Sitemaps in Search Console",
    sitemap.length
      ? sitemap.map((s) => `- ${s.path}: last read ${s.lastDownloaded ?? "never"}, ${s.errors ?? 0} errors, ${s.warnings ?? 0} warnings, ${(s.contents ?? []).map((c) => `${c.submitted ?? "?"} ${c.type}`).join(", ")} submitted`).join("\n")
      : "None submitted.",
  ];

  const sitemapResponse = await fetch(`${site}/sitemap.xml`, { signal: AbortSignal.timeout(30_000) });
  if (!sitemapResponse.ok) throw new Error(`${site}/sitemap.xml answered ${sitemapResponse.status}`);
  const xml = await sitemapResponse.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).slice(0, config.inspectUrls);
  const inspection = searchConsole(env, { root: "/v1" });
  lines.push("\n### URL Inspection of the sitemap's URLs");
  for (const url of urls) {
    type Inspection = { inspectionResult?: { indexStatusResult?: { verdict?: string; coverageState?: string; lastCrawlTime?: string; googleCanonical?: string; userCanonical?: string } } };
    const result = await inspection.post<Inspection>("/urlInspection/index:inspect", { inspectionUrl: url, siteUrl: config.searchConsoleSite });
    const status = result.inspectionResult?.indexStatusResult ?? {};
    const canonical = status.googleCanonical && status.userCanonical && status.googleCanonical !== status.userCanonical ? `; Google picked ${status.googleCanonical} as canonical` : "";
    lines.push(`- ${url}: ${status.verdict ?? "?"}, ${status.coverageState ?? "?"}, last crawled ${status.lastCrawlTime ?? "never"}${canonical}`);
  }
  if (!urls.length) lines.push("The sitemap lists no URLs.");
  return lines.join("\n");
}
