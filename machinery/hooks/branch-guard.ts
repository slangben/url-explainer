/**
 * Branch-guard (PreToolUse on Bash): the agent touches only branches and PRs
 * it created, which it names `autonomy/…`. The owner's branches and PRs, and
 * `main` itself, are off limits: no pushing to them, deleting or renaming
 * them, or changing their PRs (merge, close, edit, comment, review, …).
 * New branches must be named `autonomy/…`, and force pushes go only to them.
 */
import { ASK_INSTEAD, currentBranch, runHook, type Guard, type GuardContext } from "./hook.ts";
import { ghApiMutates, optionValues, positionals, simpleCommands } from "./shell.ts";
import { pullRequest } from "./pull-request.ts";

export const AGENT_BRANCH_PREFIX = "autonomy/";

const isAgentBranch = (branch: string) => branch.startsWith(AGENT_BRANCH_PREFIX) && branch.length > AGENT_BRANCH_PREFIX.length;

/** gh pr subcommands that only read. Everything else changes the PR. */
const PR_READ_ONLY = new Set(["list", "view", "status", "diff", "checks", "checkout"]);

export const branchGuard: Guard = async (call, context) => {
  if (call.tool_name !== "Bash") return null;
  for (const words of simpleCommands(String(call.tool_input.command ?? ""))) {
    const touched = await branchesTouched(words, context);
    const foreign = touched.filter((b) => !isAgentBranch(b));
    if (foreign.length) {
      return `Branch-guard: this touches ${foreign.map((b) => `\`${b}\``).join(", ")}, which the Autonomy system didn't create. Work only on branches named \`${AGENT_BRANCH_PREFIX}…\` and their PRs. ${ASK_INSTEAD}`;
    }
    if (words[0] === "gh" && words[1] === "api" && ghApiMutates(words.slice(2)) && words.some((w) => /git\/refs|\/pulls\b|\/merges\b/.test(w))) {
      return "Branch-guard: change branches and PRs with git and `gh pr`, not `gh api`, so the change can be checked.";
    }
  }
  return null;
};

/** The branches a simple command would change (push, delete, rename, create, or change the PR of). */
async function branchesTouched([program, sub, ...args]: string[], { projectDir, env }: GuardContext): Promise<string[]> {
  if (program === "git" && sub === "push") return pushTargets(args, projectDir);
  if (program === "git" && sub === "branch") return branchTargets(args);
  if (program === "git" && (sub === "checkout" || sub === "switch")) return optionValues(args, ["-b", "-B", "-c", "-C", "--orphan"]);
  if (program === "git" && sub === "worktree" && args[0] === "add") return optionValues(args, ["-b", "-B"]);
  if (program === "gh" && sub === "pr") {
    const [action, ...rest] = args;
    if (action === undefined || PR_READ_ONLY.has(action)) return [];
    if (action === "create") return [optionValues(rest, ["--head", "-H"])[0] ?? currentBranch(projectDir)];
    return [(await pullRequest(rest, projectDir, env)).head.ref];
  }
  return [];
}

function pushTargets(args: string[], projectDir: string): string[] {
  if (args.some((a) => ["--all", "--mirror", "--branches", "--prune"].includes(a))) return ["(every branch)"];
  const [, ...refspecs] = positionals(args, ["--repo", "-o", "--push-option", "--receive-pack", "--exec"]);
  if (refspecs.length === 0) return [currentBranch(projectDir)];
  return refspecs.map((spec) => {
    const destination = spec.replace(/^\+/, "").split(":").pop() || spec;
    const branch = destination === "HEAD" ? currentBranch(projectDir) : destination;
    return branch.replace(/^refs\/heads\//, "");
  });
}

function branchTargets(args: string[]): string[] {
  const names = positionals(args, ["--set-upstream-to", "-u", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--format", "--sort"]);
  const flags = args.filter((a) => a.startsWith("-"));
  const changes = (...f: string[]) => flags.some((a) => f.includes(a));
  if (changes("-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy")) return names;
  if (changes("-u", "--set-upstream-to", "--unset-upstream", "--edit-description")) return [];
  if (changes("-l", "--list", "-a", "--all", "-r", "--remotes", "--show-current", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "-v", "-vv")) return [];
  // `git branch <name> [<start>]` creates <name>.
  return names.slice(0, 1);
}

if (import.meta.main) await runHook(branchGuard);
