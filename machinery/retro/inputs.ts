/**
 * The Retro run's inputs for the week before `now`, as Markdown sections:
 * the run log, rollbacks, first-attempt Gate failures (from the run
 * transcripts), `autonomy:stuck` issues, vetoes with their reasons, and the
 * owner's comments. A section that can't be gathered says why.
 */
import type { JsonApi } from "../services/http.ts";
import { allPages, labelsOf, type Issue } from "../github/issues.ts";
import { AGENT_MARKER } from "../github/marker.ts";
import { findVetoes, isOwners, type GitHubComment } from "../github/vetoes.ts";
import { firstGateRun, readRunLog, transcriptsBetween, type Transcript } from "../runner/history.ts";
import { readSignals } from "../signals.ts";

const DAY = 86_400_000;
const NONE = "_None this week._";

interface Item extends Issue {
  html_url?: string;
  closed_at?: string | null;
  pull_request?: { merged_at?: string | null };
}



export interface RetroInputs {
  markdown: string;
  /** The week's transcripts, oldest first. */
  transcripts: string[];
}

export async function gatherInputs(api: JsonApi, slug: string, state: string, now: Date): Promise<RetroInputs> {
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const until = now.toISOString();
  const transcripts = transcriptsBetween(state, since);
  const items = allPages<Item>(api, `/repos/${slug}/issues`, { state: "all", since });
  items.catch(() => {}); // Reported by the sections that need it.
  const shown = new Set<number>();

  const sections: [string, () => Promise<string> | string][] = [
    ["Run log", () => runLog(state, since)],
    ["Rollbacks", () => rollbacks(state, since)],
    ["First-attempt Gate failures", () => gateFailures(transcripts)],
    ["Stuck issues", async () => stuck(await items, since)],
    ["Vetoes", async () => vetoes(api, slug, await items, since, until, shown)],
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
  parts.push(`## Transcripts\n\n${transcripts.map((t) => `- ${t.file}`).join("\n") || NONE}`);
  return { markdown: parts.join("\n\n") + "\n", transcripts: transcripts.map((t) => t.file) };
}

function runLog(state: string, since: string): string {
  return readRunLog(state)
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

/** Runs whose first Gate run with a known result failed, with where and how. */
function gateFailures(transcripts: Transcript[]): string {
  const failures: string[] = [];
  for (const { file, runId } of transcripts) {
    const first = firstGateRun(file);
    if (!first || !first.failed) continue;
    const where = first.gate ? `failed at the ${first.gate} Gate` : "failed before any Gate ran";
    failures.push(`- ${runId} ${where} (\`${first.command}\`; transcript ${file}):\n\n${indent("```\n" + tail(first.output) + "\n```")}`);
  }
  return failures.join("\n");
}

function stuck(items: Item[], since: string): string {
  return items
    .filter((i) => labelsOf(i).includes("autonomy:stuck") && (i.created_at >= since || (i.closed_at ?? "") >= since))
    .map((i) => `- #${i.number} ${i.title} (${i.closed_at ? "closed" : "open"})${i.html_url ? ` ${i.html_url}` : ""}\n${indent(clip(stripMarker(i.body ?? ""), 600))}`)
    .join("\n");
}

/** Vetoed or unbuilt closed Ideas and unmerged closed PRs of the week, with the owner's comments as reasons. */
async function vetoes(api: JsonApi, slug: string, items: Item[], since: string, until: string, shown: Set<number>): Promise<string> {
  const pulls = items
    .filter((i) => i.pull_request)
    .map((i) => ({ number: i.number, title: i.title, html_url: i.html_url, body: i.body, closed_at: i.closed_at ?? null, merged_at: i.pull_request?.merged_at ?? null }));
  const found = await findVetoes(api, slug, items.filter((i) => !i.pull_request && labelsOf(i).includes("autonomy:idea")), pulls, since, until);
  return found
    .map((veto) => {
      for (const c of veto.ownerComments) shown.add(c.id);
      const reasons = veto.ownerComments.length
        ? veto.ownerComments.map((c) => indent(`> ${clip(c.body, 1000).replace(/\n/g, "\n> ")}`)).join("\n")
        : indent("_No comment from the owner._");
      return `- #${veto.number} ${veto.title} (${veto.status})${veto.url ? ` ${veto.url}` : ""}\n${reasons}`;
    })
    .join("\n");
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
