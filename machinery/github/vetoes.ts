/**
 * Vetoes: the owner saying no to the system's work. An Idea gets the
 * `autonomy:vetoed` label, or is closed without having been built; a PR of
 * the system's is closed without merging. Each carries the owner's comments
 * as reasons and the time it happened (the label event, or the close).
 */
import type { JsonApi } from "../services/http.ts";
import { allPages, labelsOf, type Issue } from "./issues.ts";
import { isAgentWritten } from "./marker.ts";
import { IDEA_ACTED_MARKER } from "../improve/queue.ts";

export interface GitHubComment {
  id: number;
  body: string;
  created_at: string;
  html_url?: string;
  issue_url?: string;
  pull_request_url?: string;
  user?: { type?: string };
}

export interface IdeaIssue extends Issue {
  html_url?: string;
  closed_at?: string | null;
}

export interface ClosedPull {
  number: number;
  title: string;
  html_url?: string;
  body: string | null;
  closed_at: string | null;
  merged_at: string | null;
}

export interface Veto {
  number: number;
  title: string;
  url?: string;
  status: "vetoed" | "closed" | "closed without merging";
  at: string;
  ownerComments: GitHubComment[];
}

/** A comment the owner wrote: no agent marker, and not a bot's. */
export const isOwners = (c: GitHubComment) => !isAgentWritten(c.body) && c.user?.type !== "Bot";

/** Vetoes that happened in [since, until), oldest first. */
export async function findVetoes(api: JsonApi, slug: string, ideas: IdeaIssue[], pulls: ClosedPull[], since: string, until: string): Promise<Veto[]> {
  const inWindow = (time: string | null | undefined) => !!time && time >= since && time < until;
  const comments = (number: number) => allPages<GitHubComment>(api, `/repos/${slug}/issues/${number}/comments`);
  const vetoes: Veto[] = [];

  for (const idea of ideas) {
    if (idea.pull_request || !labelsOf(idea).includes("autonomy:idea")) continue;
    let at: string | null = null;
    let status: Veto["status"] = "closed";
    if (labelsOf(idea).includes("autonomy:vetoed")) {
      const events = await allPages<{ event: string; label?: { name: string }; created_at: string }>(api, `/repos/${slug}/issues/${idea.number}/events`);
      at = events.filter((e) => e.event === "labeled" && e.label?.name === "autonomy:vetoed").at(-1)?.created_at ?? null;
      status = "vetoed";
    } else if (inWindow(idea.closed_at)) {
      at = idea.closed_at!;
    }
    if (!inWindow(at)) continue;
    const all = await comments(idea.number);
    if (status === "closed" && all.some((c) => c.body.includes(IDEA_ACTED_MARKER))) continue; // Built, not vetoed.
    vetoes.push({ number: idea.number, title: idea.title, url: idea.html_url, status, at: at!, ownerComments: all.filter(isOwners) });
  }

  for (const pull of pulls) {
    if (pull.merged_at || !inWindow(pull.closed_at) || !isAgentWritten(pull.body)) continue;
    const all = await comments(pull.number);
    vetoes.push({ number: pull.number, title: pull.title, url: pull.html_url, status: "closed without merging", at: pull.closed_at!, ownerComments: all.filter(isOwners) });
  }
  return vetoes.sort((a, b) => a.at.localeCompare(b.at));
}
