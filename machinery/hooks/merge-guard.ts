/**
 * Merge-guard (PreToolUse on Bash): guards the one irreversible step, merging
 * a PR. It denies `gh pr merge` (and merging through `gh api`) unless:
 * - merging is on: `autonomy/merging` on origin/main says `on` (it starts
 *   `off`; the owner switches it on, and turning it off again is an Ask);
 * - no deploy watch is in progress (the deploy watcher holds the
 *   `deploy-watch` file in the state directory while it watches), the
 *   watcher isn't stuck, and it has judged the newest commit on `main`
 *   (deploy-state.json), so merges never stack up unjudged;
 * - the Gate runner passed on the PR's current head (scripts/gates.sh records
 *   each commit it passed, in the repo's git directory);
 * - the PR's diff doesn't weaken a Gate (see gate-files.ts).
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ASK_INSTEAD, BASE_REF, git, runHook, type Guard, type GuardContext } from "./hook.ts";
import { declaresDesignChange, weakenings } from "./gate-files.ts";
import { simpleCommands } from "./shell.ts";
import { pullRequest } from "./pull-request.ts";
import { readDeployState } from "../deploy/state.ts";

/** The file, in the git directory shared by all worktrees, listing every commit the Gate runner passed. */
export const VERIFIED_FILE = "autonomy-verified";
export const DEPLOY_WATCH_FILE = "deploy-watch";
export const DESIGN_CHANGE_LABEL = "design-change";

export function stateDir(env: NodeJS.ProcessEnv): string {
  return env.AUTONOMY_STATE_DIR || join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "autonomy");
}

export const mergeGuard: Guard = async (call, context) => {
  if (call.tool_name !== "Bash") return null;
  for (const words of simpleCommands(String(call.tool_input.command ?? ""))) {
    if (words[0] === "gh" && words[1] === "api" && words.some((w) => /\/merge\b|mergePullRequest|enablePullRequestAutoMerge/.test(w))) {
      return "Merge-guard: merge PRs with `gh pr merge`, not `gh api`, so the merge can be checked.";
    }
    if (words[0] === "gh" && words[1] === "pr" && words[2] === "merge") {
      const reason = await checkMerge(words.slice(3), context);
      if (reason) return reason;
    }
  }
  return null;
};

async function checkMerge(args: string[], { projectDir, env }: GuardContext): Promise<string | null> {
  const switchValue = (git(projectDir, ["show", `${BASE_REF}:autonomy/merging`]) ?? "off").trim();
  if (switchValue !== "on") {
    return "Merge-guard: merging is off. Leave the PR open and say in your summary that it's ready; the owner merges it.";
  }
  if (existsSync(join(stateDir(env), DEPLOY_WATCH_FILE))) {
    return "Merge-guard: a deploy watch is in progress. Wait until it has finished before merging.";
  }
  const deploys = readDeployState(stateDir(env));
  if (!deploys) return "Merge-guard: the deploy watcher hasn't judged a deploy yet, so there is nothing to roll back to. Wait for it.";
  if (deploys.mode === "stuck") return "Merge-guard: the deploy watcher is stuck after a failed rollback (see the `autonomy:stuck` issue). Don't merge until the owner has reset it.";
  const main = (git(projectDir, ["ls-remote", "origin", "refs/heads/main"]) ?? "").split(/\s/)[0];
  if (!main) throw new Error("couldn't read main from origin");
  if (main !== deploys.last_judged_sha) {
    return `Merge-guard: the deploy of main's newest commit (${main.slice(0, 7)}) hasn't been judged yet. Merge again once the deploy watcher has judged it.`;
  }

  const pr = await pullRequest(args, projectDir, env);
  const headSha = pr.head.sha;
  if (!verifiedCommits(projectDir).includes(headSha)) {
    return `Merge-guard: the Gate runner hasn't passed on PR #${pr.number}'s head (${headSha.slice(0, 7)}). Check out that commit with a clean tree, run \`scripts/gates.sh\` with no arguments, and merge once it passes.`;
  }
  if (git(projectDir, ["cat-file", "-e", `${headSha}^{commit}`]) === null) {
    return `Merge-guard: PR #${pr.number}'s head ${headSha.slice(0, 7)} isn't in the local repository; fetch it first.`;
  }

  const base = (git(projectDir, ["merge-base", BASE_REF, headSha]) ?? "").trim();
  if (!base) return `Merge-guard: PR #${pr.number} has no common history with ${BASE_REF}.`;
  const designChange =
    pr.labels.some((l) => l.name === DESIGN_CHANGE_LABEL) ||
    declaresDesignChange(git(projectDir, ["log", `${base}..${headSha}`, "--format=%B"]) ?? "");
  const changed = (git(projectDir, ["diff", "--name-only", "--no-renames", base, headSha]) ?? "").split("\n").filter(Boolean);
  const reasons = changed.flatMap((path) =>
    weakenings(path, git(projectDir, ["show", `${base}:${path}`]), git(projectDir, ["show", `${headSha}:${path}`]), {
      designChange,
    }),
  );
  if (reasons.length) {
    return `Merge-guard: PR #${pr.number} weakens a Gate, so it can't be merged autonomously.\n- ${reasons.join("\n- ")}\n${ASK_INSTEAD} Link the PR from the Ask.`;
  }
  return null;
}

/** The commits the Gate runner passed, as scripts/gates.sh records them. */
function verifiedCommits(projectDir: string): string[] {
  const gitDir = (git(projectDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) ?? "").trim();
  const file = join(gitDir, VERIFIED_FILE);
  return gitDir && existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
}

if (import.meta.main) await runHook(mergeGuard);
