/**
 * What an Improve run works on, from GitHub: the owner's open Requests, the
 * Ideas whose veto window has passed, and how many Ideas and Design changes
 * this week has used.
 */
import type { JsonApi } from "../services/http.ts";
import { isAgentWritten } from "../github/marker.ts";
import { allPages, isRequest, labelsOf, lastWords, openIssues, type Comment, type Issue } from "../github/issues.ts";

/** An agent comment with this marker says the Idea changed materially: its veto window starts again. */
export const IDEA_CHANGED_MARKER = "<!-- autonomy-idea-changed -->";
/** An agent comment with this marker says the Idea has been acted on (its PR is open or merged). */
export const IDEA_ACTED_MARKER = "<!-- autonomy-idea-acted -->";

const DAY = 86_400_000;

export interface QueueItem {
  kind: "request" | "idea";
  issue: number;
  title: string;
}

export interface Queue {
  requests: QueueItem[];
  ideas: QueueItem[];
  /** Ideas skipped, and why (for the run's log). */
  skipped: string[];
  ideasThisWeek: number;
  designChangesThisWeek: number;
}

export async function buildQueue(
  api: JsonApi,
  slug: string,
  { now, requestsSince, vetoWindowDays }: { now: Date; requestsSince: string; vetoWindowDays: number },
): Promise<Queue> {
  const issues = await openIssues(api, slug);
  const comments = (issue: Issue) => allPages<Comment>(api, `/repos/${slug}/issues/${issue.number}/comments`);
  const openPrs = await allPages<{ body: string | null }>(api, `/repos/${slug}/pulls`, { state: "open" });
  const referenced = (n: number) => openPrs.some((pr) => new RegExp(`#${n}\\b`).test(pr.body ?? ""));

  const queue: Queue = { requests: [], ideas: [], skipped: [], ideasThisWeek: 0, designChangesThisWeek: 0 };

  for (const issue of issues.filter((i) => isRequest(i, requestsSince)).sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (referenced(issue.number)) queue.skipped.push(`Request #${issue.number}: an open PR handles it`);
    else queue.requests.push({ kind: "request", issue: issue.number, title: issue.title });
  }

  const ready: { item: QueueItem; score: number; evidence: boolean; created: string }[] = [];
  for (const issue of issues.filter((i) => labelsOf(i).includes("autonomy:idea"))) {
    const why = await vetoCheck(issue, await comments(issue), now, vetoWindowDays);
    if (why) {
      queue.skipped.push(`Idea #${issue.number}: ${why}`);
      continue;
    }
    const body = issue.body ?? "";
    ready.push({
      item: { kind: "idea", issue: issue.number, title: issue.title },
      score: Number(/\*\*Score:\*\*\s*([\d.]+)/.exec(body)?.[1] ?? 0),
      evidence: !/reasoning only/i.test(/\*\*Evidence:\*\*([^\n]*)/.exec(body)?.[1] ?? "reasoning only"),
      created: issue.created_at,
    });
  }
  // Best bets first: impact × confidence ÷ effort, evidence-backed Ideas winning ties.
  ready.sort((a, b) => b.score - a.score || Number(b.evidence) - Number(a.evidence) || a.created.localeCompare(b.created));
  queue.ideas = ready.map((r) => r.item);

  Object.assign(queue, await weeklyCounts(api, slug, now));
  return queue;
}

/** Idea issues the agent opened, and Design-change PRs, in the last 7 days. */
export async function weeklyCounts(api: JsonApi, slug: string, now: Date) {
  const weekAgo = new Date(now.getTime() - 7 * DAY).toISOString();
  const recent = (label: string) => allPages<Issue>(api, `/repos/${slug}/issues`, { labels: label, state: "all", since: weekAgo });
  return {
    ideasThisWeek: (await recent("autonomy:idea")).filter((i) => !i.pull_request && i.created_at >= weekAgo && isAgentWritten(i.body)).length,
    designChangesThisWeek: (await recent("design-change")).filter((i) => i.pull_request && i.created_at >= weekAgo).length,
  };
}

/**
 * Why an open Idea can't be acted on yet, or null if it can. The owner
 * vetoes with the `autonomy:vetoed` label or by closing it (closed Ideas
 * aren't listed). The window lasts `vetoWindowDays` from its opening or its
 * last material change; an unanswered owner comment holds it too.
 */
export function vetoCheck(issue: Issue, comments: Comment[], now: Date, vetoWindowDays: number): string | null {
  if (labelsOf(issue).includes("autonomy:vetoed")) return "vetoed";
  if (comments.some((c) => isAgentWritten(c.body) && c.body.includes(IDEA_ACTED_MARKER))) return "already acted on";
  const changes = comments.filter((c) => isAgentWritten(c.body) && c.body.includes(IDEA_CHANGED_MARKER)).map((c) => c.created_at);
  const windowStart = [issue.created_at, ...changes].sort().at(-1)!;
  const windowEnd = new Date(Date.parse(windowStart) + vetoWindowDays * DAY);
  if (now < windowEnd) return `its veto window runs until ${windowEnd.toISOString()}`;
  const last = lastWords(issue, comments);
  if (last.owner && last.owner > (last.agent ?? "")) return "the owner's latest comment hasn't been answered";
  return null;
}
