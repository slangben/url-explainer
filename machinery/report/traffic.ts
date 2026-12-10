/**
 * The traffic sections: the North Star (weekly visitors) with Search Console
 * clicks and impressions over five weeks, and Usage (pageviews, events and
 * Hits per Share link format against last week), from GoatCounter.
 */
import type { JsonApi } from "../services/http.ts";
import { lastDay, localDay, type ReportWeek } from "./week.ts";

interface Hit {
  path: string;
  event: boolean;
  count: number;
}

/** The week's counts per path and event. */
export async function weekHits(goatcounter: JsonApi, week: ReportWeek): Promise<Hit[]> {
  const { hits } = await goatcounter.get<{ hits: Hit[] }>("/stats/hits", { start: localDay(week.start), end: lastDay(week), limit: 100 });
  return hits;
}

/** Visitors to pages: no events, and no OG images (fetched by link previews, not people). */
export const pageVisitors = (hits: Hit[]) => hits.filter((h) => !h.event && !h.path.endsWith("/og")).reduce((sum, h) => sum + h.count, 0);

type Searches = Map<string, { clicks: number; impressions: number }>;

/** Search Console clicks and impressions per week, keyed by week label. */
export async function searchesByWeek(searchConsole: JsonApi, site: string, weeks: ReportWeek[]): Promise<Searches> {
  const { rows = [] } = await searchConsole.post<{ rows?: { keys: string[]; clicks: number; impressions: number }[] }>(
    `/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
    { startDate: localDay(weeks[0].start), endDate: lastDay(weeks.at(-1)!), dimensions: ["date"], rowLimit: 1000 },
  );
  const byWeek: Searches = new Map(weeks.map((w) => [w.label, { clicks: 0, impressions: 0 }]));
  for (const row of rows) {
    const week = weeks.find((w) => row.keys[0] >= localDay(w.start) && row.keys[0] <= lastDay(w));
    if (!week) continue;
    const sums = byWeek.get(week.label)!;
    sums.clicks += row.clicks;
    sums.impressions += row.impressions;
  }
  return byWeek;
}

export function northStar(weeks: ReportWeek[], visitors: number[] | Error, searches: Searches | Error): string {
  const lines: string[] = [];
  if (visitors instanceof Error) {
    lines.push(`_Unavailable: ${visitors.message}_`);
  } else {
    const [now, before] = [visitors.at(-1)!, visitors.at(-2)!];
    lines.push(`**${now}** weekly visitors (page visits, without events or OG images), ${change(now, before)} on last week (${before}).`);
  }
  if (searches instanceof Error) lines.push(`Search Console: _Unavailable: ${searches.message}_`);
  lines.push(
    "",
    "| Week | Visitors | Search clicks | Search impressions |",
    "|---|---|---|---|",
    ...weeks.map((w, n) => {
      const s = searches instanceof Error ? null : searches.get(w.label);
      return `| ${w.label} | ${visitors instanceof Error ? "–" : visitors[n]} | ${s ? s.clicks : "–"} | ${s ? s.impressions : "–"} |`;
    }),
    "",
    "Search Console data lags by two or three days, so the last days of the week may be missing.",
  );
  return lines.join("\n");
}

export function usage(thisWeek: Hit[], lastWeek: Hit[]): string {
  const count = (hits: Hit[], path: string, event = false) => hits.filter((h) => h.path === path && h.event === event).reduce((sum, h) => sum + h.count, 0);
  const events = [...new Set([...thisWeek, ...lastWeek].filter((h) => h.event).map((h) => h.path))].sort(
    (a, b) => count(thisWeek, b, true) - count(thisWeek, a, true) || a.localeCompare(b),
  );
  const formats = [...new Set([...thisWeek, ...lastWeek].map((h) => /^\/s\/:([\w-]+)(\/og)?$/.exec(h.path)?.[1]).filter((f): f is string => !!f))].sort(
    (a, b) => count(thisWeek, `/s/:${b}`) - count(thisWeek, `/s/:${a}`) || a.localeCompare(b),
  );
  return [
    "| | This week | Last week |",
    "|---|---|---|",
    `| Pageviews | ${pageVisitors(thisWeek)} | ${pageVisitors(lastWeek)} |`,
    "",
    "**Events**",
    "",
    ...(events.length ? ["| Event | This week | Last week |", "|---|---|---|", ...events.map((e) => `| ${e} | ${count(thisWeek, e, true)} | ${count(lastWeek, e, true)} |`)] : ["No events."]),
    "",
    "**Hits per Share link format** (counted by the server, bots included)",
    "",
    ...(formats.length
      ? [
          "| Format | Share page | Last week | OG image | Last week |",
          "|---|---|---|---|---|",
          ...formats.map((f) => `| ${f} | ${count(thisWeek, `/s/:${f}`)} | ${count(lastWeek, `/s/:${f}`)} | ${count(thisWeek, `/s/:${f}/og`)} | ${count(lastWeek, `/s/:${f}/og`)} |`),
        ]
      : ["No Hits."]),
  ].join("\n");
}

function change(now: number, before: number): string {
  if (before === 0) return now === 0 ? "no change" : "new";
  const percent = Math.round(((now - before) / before) * 100);
  return `${percent >= 0 ? "+" : ""}${percent}%`;
}
