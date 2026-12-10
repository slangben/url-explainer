/**
 * Production health: the week's production deploys (Netlify), rollbacks (the
 * deploy watcher's signals), new and resolved Sentry errors, the Gate status
 * of `main`, and when the credentials expire.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonApi } from "../services/http.ts";
import { readSignals } from "../signals.ts";
import { contains, type ReportWeek } from "./week.ts";

interface Deploy {
  context: string;
  state: string;
  created_at: string;
}

export async function deploys(netlify: JsonApi, siteId: string, week: ReportWeek): Promise<string> {
  // Newest first: page until the deploys are older than the week.
  const all: Deploy[] = [];
  for (let page = 1; ; page++) {
    const batch = await netlify.get<Deploy[]>(`/sites/${siteId}/deploys`, { per_page: 100, page });
    all.push(...batch);
    if (batch.length < 100 || batch.at(-1)!.created_at < week.start.toISOString()) break;
  }
  const production = all.filter((d) => d.context === "production" && contains(week, d.created_at));
  const ready = production.filter((d) => d.state === "ready").length;
  const failed = production.filter((d) => d.state === "error").length;
  const other = production.length - ready - failed;
  return `${production.length} production deploys: ${ready} ready, ${failed} failed${other ? `, ${other} other` : ""}.`;
}

export function rollbacks(state: string, week: ReportWeek): string {
  const found = readSignals(state).filter((s) => s.kind === "production-broken" && contains(week, s.createdAt));
  return found.length ? found.map((s) => `- ${s.createdAt.slice(0, 16).replace("T", " ")} UTC: ${s.summary}`).join("\n") : "No rollbacks.";
}

interface SentryIssue {
  shortId: string;
  title: string;
  permalink?: string;
  count?: string;
}

export async function sentryErrors(sentry: JsonApi, org: string, project: string, week: ReportWeek): Promise<string> {
  const path = `/projects/${org}/${project}/issues/`;
  const from = week.start.toISOString();
  const to = week.end.toISOString();
  const query = (q: string) => sentry.get<SentryIssue[]>(path, { query: q, statsPeriod: "", limit: 100 });
  const fresh = await query(`firstSeen:>=${from} firstSeen:<${to}`);
  const resolved = await query(`is:resolved lastSeen:>=${from}`);
  const unresolved = await query("is:unresolved");
  const item = (i: SentryIssue) => `- ${i.permalink ? `[${i.shortId}](${i.permalink})` : i.shortId} ${i.title}${i.count ? ` (${i.count} events)` : ""}`;
  return [
    `**New errors:** ${fresh.length ? "" : "none."}`,
    ...fresh.map(item),
    `**Resolved** (seen this week, resolved now): ${resolved.length ? "" : "none."}`,
    ...resolved.map(item),
    `${unresolved.length >= 100 ? "100 or more" : unresolved.length} unresolved in all.`,
  ].join("\n");
}

/** Whether `main`'s newest commit passed a full Gate run (the Gate runner records it in the git directory). */
export function gateStatus(repo: string): string {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const head = git("rev-parse", "origin/main");
  const file = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "autonomy-verified");
  const verified = existsSync(file) && readFileSync(file, "utf8").split("\n").includes(head);
  return `\`main\` is at ${head.slice(0, 7)}: ${verified ? "verified by a full Gate run" : "not verified by a full Gate run yet (the signal poller runs the Gates on `main` twice a day)"}.`;
}
