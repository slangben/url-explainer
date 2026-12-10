/**
 * Publishing: the week's report issue is opened (or updated, on a second run
 * in the same week) and pinned; earlier reports are unpinned and closed.
 * Renewal Asks are opened before a credential expires.
 */
import type { JsonApi } from "../services/http.ts";
import { allPages, type Issue } from "../github/issues.ts";
import { agentBody } from "../github/marker.ts";

interface IssueRef {
  number: number;
  node_id: string;
  html_url?: string;
  title: string;
}

const PIN = "mutation($id: ID!) { pinIssue(input: { issueId: $id }) { issue { number } } }";
const UNPIN = "mutation($id: ID!) { unpinIssue(input: { issueId: $id }) { issue { number } } }";

async function graphql(api: JsonApi, query: string, id: string) {
  const answer = await api.post<{ errors?: { message: string }[] }>("/graphql", { query, variables: { id } });
  if (answer?.errors?.length) throw new Error(`GitHub GraphQL: ${answer.errors.map((e) => e.message).join("; ")}`);
}

/** Opens or updates the report, pins it, and closes and unpins the others. Problems that don't stop it are returned. */
export async function publishReport(api: JsonApi, slug: string, title: string, body: string): Promise<{ issue: IssueRef; problems: string[] }> {
  const problems: string[] = [];
  const open = (await allPages<IssueRef & Issue>(api, `/repos/${slug}/issues`, { labels: "autonomy:report", state: "open" })).filter((i) => !i.pull_request);
  const existing = open.find((i) => i.title === title);
  let issue: IssueRef;
  if (existing) {
    await api.request("PATCH", `/repos/${slug}/issues/${existing.number}`, { body: { body: agentBody(body) } });
    issue = existing;
  } else {
    issue = await api.post<IssueRef>(`/repos/${slug}/issues`, { title, body: agentBody(body), labels: ["autonomy:report"] });
  }
  for (const old of open.filter((i) => i.number !== issue.number)) {
    try {
      await graphql(api, UNPIN, old.node_id);
    } catch (error) {
      problems.push(`unpinning #${old.number}: ${message(error)}`);
    }
    await api.request("PATCH", `/repos/${slug}/issues/${old.number}`, { body: { state: "closed", state_reason: "completed" } });
  }
  try {
    await graphql(api, PIN, issue.node_id);
  } catch (error) {
    problems.push(`pinning #${issue.number}: ${message(error)}`);
  }
  return { issue, problems };
}

export interface Credential {
  key: string;
  label: string;
  renew: string;
}

export const CREDENTIALS: Credential[] = [
  {
    key: "setup-token",
    label: "setup-token",
    renew:
      "On the home server, run `claude setup-token`, put the new token in `CLAUDE_CODE_OAUTH_TOKEN` in `~/.config/autonomy/env`, and set the new expiry date under `tokenExpiry` in `autonomy/report.json`.",
  },
  {
    key: "netlify",
    label: "Netlify token",
    renew:
      "In Netlify, under User settings → Applications → Personal access tokens, create a new token with a one-year expiry. Put it in `NETLIFY_AUTH_TOKEN` in `~/.config/autonomy/env`, set the new expiry date under `tokenExpiry` in `autonomy/report.json`, and then delete the old token.",
  },
];

const askTitle = (c: Credential, expiry: string) => `Ask: renew the ${c.label} before ${expiry}`;

/**
 * For each credential: its expiry line for the report, after opening a
 * renewal Ask when it expires within `days` and no renewal Ask is open.
 */
export async function credentialStatus(
  api: JsonApi,
  slug: string,
  expiries: Record<string, string | null>,
  days: number,
  openAsks: { number: number; title: string; html_url?: string }[],
  now: Date,
): Promise<string> {
  const lines: string[] = [];
  for (const credential of CREDENTIALS) {
    const expiry = expiries[credential.key];
    if (!expiry) {
      lines.push(`- ${credential.label}: expiry not set in autonomy/report.json`);
      continue;
    }
    const daysLeft = Math.ceil((Date.parse(expiry) - now.getTime()) / 86_400_000);
    let ask = openAsks.find((a) => a.title.startsWith(`Ask: renew the ${credential.label} before`));
    if (!ask && daysLeft <= days) {
      ask = await api.post<{ number: number; title: string; html_url?: string }>(`/repos/${slug}/issues`, {
        title: askTitle(credential, expiry),
        labels: ["autonomy:ask"],
        body: agentBody(
          [
            `**What.** Renew the ${credential.label}: it expires on ${expiry}, in ${daysLeft} days.`,
            "",
            `**Why.** When it expires, the Autonomy system stops: ${credential.key === "netlify" ? "the deploy watcher can't judge deploys or roll back, and the poller can't read build failures" : "no Claude run can start"}.`,
            "",
            `**Evidence.** \`tokenExpiry.${credential.key}\` in \`autonomy/report.json\` is ${expiry}. The Weekly report raises this ${days} days ahead.`,
            "",
            `**How.** ${credential.renew}`,
            "",
            "**If you say no.** The system stops working on that date, and the Weekly report keeps listing this Ask.",
          ].join("\n"),
        ),
      });
    }
    lines.push(`- ${credential.label} expires ${expiry}, in ${daysLeft} days${ask ? `: renewal Ask [#${ask.number}](${ask.html_url ?? `https://github.com/${slug}/issues/${ask.number}`})` : ""}`);
  }
  return lines.join("\n");
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
