import { currentBranch, repoSlug } from "./hook.ts";
import { optionValues, positionals } from "./shell.ts";
import { github } from "../services/github.ts";

/** Options of `gh pr` subcommands that take a value, so their values aren't mistaken for the PR. */
const VALUE_OPTIONS = [
  "--repo", "-R", "--body", "-b", "--body-file", "-F", "--subject", "-t", "--title", "--match-head-commit",
  "--author-email", "-A", "--add-label", "--remove-label", "--add-reviewer", "--remove-reviewer",
  "--add-assignee", "--remove-assignee", "--add-project", "--remove-project", "--milestone", "-m",
  "--base", "-B", "--comment", "-c",
];

export interface PullRequest {
  number: number;
  head: { sha: string; ref: string };
  labels: { name: string }[];
}

/**
 * The PR a `gh pr <subcommand> <args>` call acts on: by number, URL or branch
 * (its first positional argument), or else the current branch's open PR.
 */
export async function pullRequest(args: string[], projectDir: string, env: NodeJS.ProcessEnv): Promise<PullRequest> {
  const repo = optionValues(args, ["--repo", "-R"])[0] ?? repoSlug(projectDir);
  const [target] = positionals(args, VALUE_OPTIONS);
  const api = github(env);
  const number = target?.match(/^#?(\d+)$/)?.[1] ?? target?.match(/\/pull\/(\d+)/)?.[1];
  if (number) return api.get<PullRequest>(`/repos/${repo}/pulls/${number}`);
  const branch = target ?? currentBranch(projectDir);
  const [owner] = repo.split("/");
  const open = await api.get<PullRequest[]>(`/repos/${repo}/pulls`, { head: `${owner}:${branch}`, state: "open" });
  if (!open[0]) throw new Error(`no open PR for branch ${branch}`);
  return open[0];
}
