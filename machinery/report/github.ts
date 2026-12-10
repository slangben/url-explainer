/**
 * The report's GitHub sections: Shipped (merged PRs by kind, with before and
 * after images for Design changes), instruction changes, new Ideas with veto
 * deadlines, Ideas acted on with metric follow-ups, open Asks and stuck
 * signals.
 */
import type { JsonApi } from "../services/http.ts";
import { allPages, labelsOf, type Issue } from "../github/issues.ts";
import { isAgentWritten } from "../github/marker.ts";
import type { GitHubComment, IdeaIssue } from "../github/vetoes.ts";
import { IDEA_ACTED_MARKER, IDEA_CHANGED_MARKER } from "../improve/queue.ts";
import { contains, type ReportWeek } from "./week.ts";

const DAY = 86_400_000;

export interface Pull {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  merged_at: string | null;
  closed_at: string | null;
  updated_at: string;
  head: { ref: string };
  base: { sha: string };
  merge_commit_sha: string | null;
  labels: { name: string }[];
}

export interface PullFile {
  filename: string;
  status: string;
}

/** Closed PRs updated since `since`, newest first (paged until older). */
export async function closedPulls(api: JsonApi, slug: string, since: string): Promise<Pull[]> {
  const pulls: Pull[] = [];
  for (let page = 1; ; page++) {
    const batch = await api.get<Pull[]>(`/repos/${slug}/pulls`, { state: "closed", sort: "updated", direction: "desc", per_page: 100, page });
    pulls.push(...batch.filter((p) => p.updated_at >= since));
    if (batch.length < 100 || batch.at(-1)!.updated_at < since) return pulls;
  }
}

export const pullFiles = (api: JsonApi, slug: string, number: number) => allPages<PullFile>(api, `/repos/${slug}/pulls/${number}/files`);

const KINDS: [string, (p: Pull) => boolean][] = [
  ["Fix", (p) => p.head.ref.startsWith("autonomy/fix-")],
  ["Design change", (p) => p.labels.some((l) => l.name === "design-change")],
  ["Improve", (p) => p.head.ref.startsWith("autonomy/improve-")],
  ["Retro", (p) => p.head.ref.startsWith("autonomy/retro-")],
  ["The owner's", () => true],
];
const ORDER = ["Fix", "Improve", "Design change", "Retro", "The owner's"];
const SNAPSHOT = /^e2e\/__snapshots__\/.+\.png$/;
const MAX_IMAGES = 6;

export function shipped(slug: string, merged: Pull[], files: Map<number, PullFile[]>): string {
  if (!merged.length) return "Nothing merged this week.";
  const groups = new Map<string, Pull[]>();
  for (const pull of [...merged].sort((a, b) => a.merged_at!.localeCompare(b.merged_at!))) {
    const kind = KINDS.find(([, test]) => test(pull))![0];
    groups.set(kind, [...(groups.get(kind) ?? []), pull]);
  }
  const parts: string[] = [];
  for (const kind of ORDER.filter((k) => groups.has(k))) {
    parts.push(`### ${kind}`, "");
    for (const pull of groups.get(kind)!) {
      parts.push(`- [#${pull.number} ${pull.title}](${pull.html_url})`);
      if (kind === "Design change") parts.push(...images(slug, pull, files.get(pull.number) ?? []));
    }
    parts.push("");
  }
  return parts.join("\n").trim();
}

function images(slug: string, pull: Pull, files: PullFile[]): string[] {
  const shots = files.filter((f) => SNAPSHOT.test(f.filename));
  if (!shots.length) return [];
  const raw = (sha: string | null, file: string) => (sha ? `<img src="https://github.com/${slug}/raw/${sha}/${file}" width="320">` : "–");
  const rows = shots.slice(0, MAX_IMAGES).map((f) => {
    const name = f.filename.replace("e2e/__snapshots__/", "");
    return `  | \`${name}\` | ${f.status === "added" ? "–" : raw(pull.base.sha, f.filename)} | ${f.status === "removed" ? "–" : raw(pull.merge_commit_sha, f.filename)} |`;
  });
  const more = shots.length > MAX_IMAGES ? [`  And ${shots.length - MAX_IMAGES} more in the PR.`] : [];
  return ["", "  | Snapshot | Before | After |", "  |---|---|---|", ...rows, ...more, ""];
}

/** Files that hold the system's instructions. */
const INSTRUCTIONS = /^(CLAUDE\.md|GLOSSARY\.md|AGENTS\.md|docs\/|\.claude\/|autonomy\/prompts\/)/;

export function instructionChanges(merged: Pull[], files: Map<number, PullFile[]>): string {
  const changed = merged
    .filter((p) => (files.get(p.number) ?? []).some((f) => INSTRUCTIONS.test(f.filename)))
    .sort((a, b) => a.merged_at!.localeCompare(b.merged_at!));
  if (!changed.length) return "No changes to the instructions this week.";
  return changed
    .map((p) => {
      const touched = (files.get(p.number) ?? []).filter((f) => INSTRUCTIONS.test(f.filename)).map((f) => `\`${f.filename}\``);
      return `- [#${p.number} ${p.title}](${p.html_url}): ${touched.join(", ")}`;
    })
    .join("\n");
}

export const listIssues = (api: JsonApi, slug: string, labels: string, state: "open" | "all") =>
  allPages<IdeaIssue & { node_id?: string }>(api, `/repos/${slug}/issues`, { labels, state }).then((all) => all.filter((i) => !i.pull_request));

const comments = (api: JsonApi, slug: string, number: number) => allPages<GitHubComment>(api, `/repos/${slug}/issues/${number}/comments`);
const link = (i: IdeaIssue) => (i.html_url ? `[#${i.number} ${i.title}](${i.html_url})` : `#${i.number} ${i.title}`);
const utc = (time: number) => `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Ideas the system opened this week, with when the owner's veto window closes. */
export async function newIdeas(api: JsonApi, slug: string, ideas: IdeaIssue[], week: ReportWeek, vetoWindowDays: number): Promise<string> {
  const lines: string[] = [];
  for (const idea of ideas.filter((i) => isAgentWritten(i.body) && contains(week, i.created_at))) {
    const changed = (await comments(api, slug, idea.number)).filter((c) => c.body.includes(IDEA_CHANGED_MARKER)).map((c) => c.created_at);
    const from = [idea.created_at, ...changed].sort().at(-1)!;
    const vetoed = labelsOf(idea).includes("autonomy:vetoed") ? " (already vetoed)" : idea.closed_at ? " (closed)" : "";
    lines.push(`- ${link(idea)}: veto by ${utc(Date.parse(from) + vetoWindowDays * DAY)}${vetoed}`);
  }
  return lines.join("\n") || "No new Ideas this week.";
}

/** Ideas built this week, and shipped Ideas whose check date has come or comes within a week. */
export async function ideasActedOn(api: JsonApi, slug: string, ideas: IdeaIssue[], week: ReportWeek, now: Date): Promise<string> {
  const acted: string[] = [];
  const followUps: string[] = [];
  const horizon = localDayUtc(now.getTime() + 7 * DAY);
  for (const idea of ideas) {
    const check = /\*\*Check date:\*\*\s*(\d{4}-\d{2}-\d{2})/.exec(idea.body ?? "")?.[1];
    const due = !!check && check <= horizon && check >= localDayUtc(week.start.getTime());
    const openOrRecent = !idea.closed_at || idea.closed_at >= week.start.toISOString();
    if (!due && !openOrRecent) continue;
    const actedOn = (await comments(api, slug, idea.number)).filter((c) => c.body.includes(IDEA_ACTED_MARKER));
    if (!actedOn.length) continue;
    if (actedOn.some((c) => contains(week, c.created_at))) acted.push(`- ${link(idea)}`);
    if (due) {
      const metric = /\*\*Metric:\*\*\s*(.*?)\s*(\*\*Check date:\*\*|$)/m.exec(idea.body ?? "")?.[1] ?? "its metric";
      followUps.push(`- ${link(idea)}: check on ${check}: ${metric}`);
    }
  }
  return [
    acted.length ? acted.join("\n") : "No Ideas acted on this week.",
    "",
    "**Metric follow-ups due**",
    "",
    followUps.length ? followUps.join("\n") : "None due.",
  ].join("\n");
}

export function openWithAge(issues: Issue[], now: Date, none: string): string {
  const open = issues.filter((i) => (i.state ?? "open") === "open");
  if (!open.length) return none;
  return open
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((i) => `- ${link(i as IdeaIssue)}, open ${Math.floor((now.getTime() - Date.parse(i.created_at)) / DAY)} days`)
    .join("\n");
}

const localDayUtc = (time: number) => new Date(time).toISOString().slice(0, 10);
