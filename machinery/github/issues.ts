/**
 * Reading issues the way the loops need them: every page, Requests, and
 * who had the last word.
 */
import type { JsonApi } from "../services/http.ts";
import { isAgentWritten } from "./marker.ts";

export interface Issue {
  number: number;
  title: string;
  body: string | null;
  state?: string;
  created_at: string;
  labels: { name: string }[];
  pull_request?: unknown;
}

export interface Comment {
  body: string;
  created_at: string;
}

/** Every page of a GitHub list (issues and comments come oldest first, so the newest are on the last page). */
export async function allPages<T>(api: JsonApi, path: string, query: Record<string, string> = {}): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const batch = await api.get<T[]>(path, { ...query, per_page: 100, page });
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** Open issues, without pull requests. */
export async function openIssues(api: JsonApi, slug: string): Promise<Issue[]> {
  return (await allPages<Issue>(api, `/repos/${slug}/issues`, { state: "open" })).filter((i) => !i.pull_request && (i.state ?? "open") === "open");
}

export const labelsOf = (issue: Issue) => issue.labels.map((l) => l.name);

/** A Request: an issue the owner opened (unmarked, no `autonomy:` label) since `since`. */
export function isRequest(issue: Issue, since: string): boolean {
  return !labelsOf(issue).some((l) => l.startsWith("autonomy:")) && !isAgentWritten(issue.body) && issue.created_at >= since;
}

/** When the owner and the agent last wrote on an issue (the body counts as the opener's). */
export function lastWords(issue: Issue, comments: Comment[]): { owner: string | null; agent: string | null; ownerText: string | null } {
  const all = [{ body: issue.body ?? "", created_at: issue.created_at }, ...comments];
  const owner = all.filter((c) => !isAgentWritten(c.body)).at(-1);
  const agent = all.filter((c) => isAgentWritten(c.body)).at(-1);
  return { owner: owner?.created_at ?? null, agent: agent?.created_at ?? null, ownerText: owner?.body ?? null };
}
