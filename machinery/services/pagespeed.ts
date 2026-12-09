import { jsonApi } from "./http.ts";

/**
 * Google's PageSpeed Insights API: a Lighthouse run on Google's side, plus
 * Chrome UX Report field data (Core Web Vitals). `PAGESPEED_API_KEY` is a
 * Google Cloud API key; without one, requests share a global quota that is
 * usually used up. Paths are below /pagespeedonline/v5,
 * e.g. `/runPagespeed`.
 */
export function pageSpeed(env: NodeJS.ProcessEnv = process.env) {
  const url = (env.PAGESPEED_API_URL || "https://www.googleapis.com").replace(/\/+$/, "");
  const api = jsonApi("PageSpeed Insights", `${url}/pagespeedonline/v5`, {});
  const key = env.PAGESPEED_API_KEY;
  return {
    ...api,
    /** Lighthouse SEO and performance for `page`, with field data. */
    run(page: string, strategy: "mobile" | "desktop" = "mobile") {
      const query = new URLSearchParams({ url: page, strategy });
      query.append("category", "SEO");
      query.append("category", "PERFORMANCE");
      if (key) query.set("key", key);
      return api.get<PageSpeedResult>(`/runPagespeed?${query}`);
    },
  };
}

export interface PageSpeedResult {
  lighthouseResult?: {
    categories: Record<string, { score: number | null }>;
    audits: Record<string, { title: string; score: number | null; scoreDisplayMode?: string; displayValue?: string }>;
  };
  loadingExperience?: { overall_category?: string; metrics?: Record<string, { percentile: number; category: string }> };
  originLoadingExperience?: { overall_category?: string; metrics?: Record<string, { percentile: number; category: string }> };
}
