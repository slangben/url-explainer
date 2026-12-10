/**
 * The Retro run's inputs for the week before `now`, as Markdown sections:
 * the run log, rollbacks, first-attempt Gate failures (from the run
 * transcripts), `autonomy:stuck` issues, vetoes with their reasons, and the
 * owner's comments. A section that can't be gathered says why.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { JsonApi } from "../services/http.ts";
import { allPages, labelsOf, type Issue } from "../github/issues.ts";
import { AGENT_MARKER, isAgentWritten } from "../github/marker.ts";
import { IDEA_ACTED_MARKER } from "../improve/queue.ts";
import { readSignals } from "../signals.ts";

const DAY = 86_400_000;
const NONE = "_None this week._";

interface Item extends Issue {
  html_url?: string;
  closed_at?: string | null;
  pull_request?: { merged_at?: string | null };
}

interface GitHubComment {
  id: number;
  body: string;
  created_at: string;
  html_url?: string;
  issue_url?: string;
  pull_request_url?: string;
  user?: { type?: string };
}

interface RunLine {
  loop: string;
  item: string;
  outcome: string;
  pr: string | null;
  start: string;
  durationSeconds: number;
  note: string;
}

export interface RetroInputs {
  markdown: string;
  /** The week's transcripts, oldest first. */
  transcripts: string[];
}

export async function gatherInputs(api: JsonApi, slug: string, state: string, now: Date): Promise<RetroInputs> {
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const transcripts = weekTranscripts(state, since);
  const items = allPages<Item>(api, `/repos/${slug}/issues`, { state: "all", since });
  items.catch(() => {}); // Reported by the sections that need it.
  const shown = new Set<number>();

  const sections: [string, () => Promise<string> | string][] = [
    ["Run log", () => runLog(state, since)],
    ["Rollbacks", () => rollbacks(state, since)],
    ["First-attempt Gate failures", () => gateFailures(transcripts)],
    ["Stuck issues", async () => stuck(await items, since)],
    ["Vetoes", async () => vetoes(api, slug, await items, since, shown)],
    ["Owner comments", async () => ownerComments(api, slug, await items.catch(() => []), since, shown)],
  ];
  const parts: string[] = [];
  for (const [heading, gather] of sections) {
    let body: string;
    try {
      body = (await gather()) || NONE;
    } catch (error) {
      body = `_Unavailable: ${error instanceof Error ? error.message : error}_`;
    }
    parts.push(`## ${heading}\n\n${body}`);
  }
  parts.push(`## Transcripts\n\n${transcripts.map((t) => `- ${t}`).join("\n") || NONE}`);
  return { markdown: parts.join("\n\n") + "\n", transcripts };
}

function runLog(state: string, since: string): string {
  const file = join(state, "runs.jsonl");
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RunLine)
    .filter((run) => run.start >= since)
    .map((run) => `- ${run.start} ${run.loop} ${run.item}: ${run.outcome}${run.pr ? ` (${run.pr})` : ""}, ${Math.round(run.durationSeconds / 60)} min. ${oneLine(run.note)}`)
    .join("\n");
}

function rollbacks(state: string, since: string): string {
  return readSignals(state)
    .filter((signal) => signal.kind === "production-broken" && signal.createdAt >= since)
    .map((signal) => `- ${signal.createdAt} ${signal.summary}\n${indent(signal.details)}`)
    .join("\n");
}

/** Transcripts of runs started since `since`, by the timestamp in their run id. */
function weekTranscripts(state: string, since: string): string[] {
  const folder = join(state, "runs");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => ({ name, started: runStart(name) }))
    .filter((run) => run.started && run.started >= since)
    .sort((a, b) => a.started!.localeCompare(b.started!))
    .map((run) => join(folder, run.name));
}

function runStart(name: string): string | null {
  const stamp = /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/.exec(name);
  return stamp ? `${stamp[1]}-${stamp[2]}-${stamp[3]}T${stamp[4]}:${stamp[5]}:${stamp[6]}.000Z` : null;
}

const GATE_RUN = /(^|[;&|(]\s*)(bash\s+)?(\.\/)?scripts\/gates\.sh\b|(^|[;&|(]\s*)yarn\s+gates\b/;

/** Runs whose first Gate run with a known result failed, with where and how. */
function gateFailures(transcripts: string[]): string {
  const failures: string[] = [];
  for (const file of transcripts) {
    const first = firstGateRun(file);
    if (!first || !first.failed) continue;
    const gates = [...first.output.matchAll(/== Gate: ([\w-]+) ==/g)];
    const where = gates.length ? `failed at the ${gates.at(-1)![1]} Gate` : "failed before any Gate ran";
    const runId = file.split("/").at(-1)!.replace(/\.jsonl$/, "");
    failures.push(`- ${runId} ${where} (\`${first.command}\`; transcript ${file}):\n\n${indent("```\n" + tail(first.output) + "\n```")}`);
  }
  return failures.join("\n");
}

function firstGateRun(file: string): { command: string; failed: boolean; output: string } | null {
  const calls = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let event: { type?: string; message?: { content?: unknown } };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const content = Array.isArray(event.message?.content) ? (event.message.content as Record<string, unknown>[]) : [];
    for (const block of content) {
      if (event.type === "assistant" && block.type === "tool_use" && block.name === "Bash") {
        const input = block.input as { command?: string; run_in_background?: boolean };
        if (GATE_RUN.test(input.command ?? "") && !input.run_in_background) calls.set(String(block.id), input.command!);
      }
      if (event.type === "user" && block.type === "tool_result" && calls.has(String(block.tool_use_id))) {
        return { command: calls.get(String(block.tool_use_id))!, failed: block.is_error === true, output: textOf(block.content) };
      }
    }
  }
  return null;
}

function stuck(items: Item[], since: string): string {
  return items
    .filter((i) => labelsOf(i).includes("autonomy:stuck") && (i.created_at >= since || (i.closed_at ?? "") >= since))
    .map((i) => `- #${i.number} ${i.title} (${i.closed_at ? "closed" : "open"})${i.html_url ? ` ${i.html_url}` : ""}\n${indent(clip(stripMarker(i.body ?? ""), 600))}`)
    .join("\n");
}

/**
 * Ideas the owner vetoed (the label) or closed without them being built, and
 * the agent's PRs closed without merging, with the owner's comments as reasons.
 */
async function vetoes(api: JsonApi, slug: string, items: Item[], since: string, shown: Set<number>): Promise<string> {
  const lines: string[] = [];
  for (const item of items) {
    const isIdea = !item.pull_request && labelsOf(item).includes("autonomy:idea");
    const closedNow = (item.closed_at ?? "") >= since;
    const vetoed = isIdea && labelsOf(item).includes("autonomy:vetoed");
    const closedPr = !!item.pull_request && !item.pull_request.merged_at && closedNow && isAgentWritten(item.body);
    if (!vetoed && !(isIdea && closedNow) && !closedPr) continue;
    const comments = await allPages<GitHubComment>(api, `/repos/${slug}/issues/${item.number}/comments`);
    if (isIdea && !vetoed && comments.some((c) => c.body.includes(IDEA_ACTED_MARKER))) continue;
    const owner = comments.filter(isOwners);
    for (const c of owner) shown.add(c.id);
    const status = vetoed ? "vetoed" : isIdea ? "closed" : "closed without merging";
    const reasons = owner.length ? owner.map((c) => indent(`> ${clip(c.body, 1000).replace(/\n/g, "\n> ")}`)).join("\n") : indent("_No comment from the owner._");
    lines.push(`- #${item.number} ${item.title} (${status})${item.html_url ? ` ${item.html_url}` : ""}\n${reasons}`);
  }
  return lines.join("\n");
}

async function ownerComments(api: JsonApi, slug: string, items: Item[], since: string, shown: Set<number>): Promise<string> {
  const titles = new Map(items.map((i) => [i.number, i.title]));
  const all = [
    ...(await allPages<GitHubComment>(api, `/repos/${slug}/issues/comments`, { since })),
    ...(await allPages<GitHubComment>(api, `/repos/${slug}/pulls/comments`, { since })),
  ];
  return all
    .filter((c) => c.created_at >= since && isOwners(c) && !shown.has(c.id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((c) => {
      const number = Number((c.issue_url ?? c.pull_request_url ?? "").split("/").at(-1));
      const on = Number.isFinite(number) && number ? `#${number}${titles.has(number) ? ` ${titles.get(number)}` : ""}` : "an unknown issue";
      return `- ${c.created_at} on ${on}${c.html_url ? ` ${c.html_url}` : ""}\n${indent(`> ${clip(c.body, 1000).replace(/\n/g, "\n> ")}`)}`;
    })
    .join("\n");
}

const isOwners = (c: GitHubComment) => !isAgentWritten(c.body) && c.user?.type !== "Bot";

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part: { text?: string }) => part.text ?? "").join("\n");
  return "";
}

function tail(text: string, lines = 30): string {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  return clip(plain.split("\n").slice(-lines).join("\n"), 3000, true);
}

function clip(text: string, max: number, fromEnd = false): string {
  if (text.length <= max) return text.trim();
  return fromEnd ? `…${text.slice(-max)}`.trim() : `${text.slice(0, max)}…`.trim();
}

const oneLine = (text: string) => clip(text.replace(/\s*\n\s*/g, " "), 500);
const indent = (text: string) => text.replace(/^/gm, "  ");
const stripMarker = (text: string) => text.replace(AGENT_MARKER, "").trim();
