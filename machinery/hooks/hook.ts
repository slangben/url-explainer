/**
 * The PreToolUse hook interface the guards share: tool-call JSON on stdin; to
 * deny, a JSON decision on stdout; to allow, no output (the normal permission
 * rules then decide).
 *
 * The guards enforce only in Autonomy runs, which the runner marks with
 * AUTONOMY_RUN=1 in Claude Code's environment (a tool call can't change it).
 * The owner's own sessions, which build and maintain the guardrails, are not
 * guarded.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export interface ToolCall {
  tool_name: string;
  tool_input: Record<string, unknown>;
  cwd?: string;
}

export interface GuardContext {
  /** The repo the run works in: the worktree, i.e. CLAUDE_PROJECT_DIR. */
  projectDir: string;
  env: NodeJS.ProcessEnv;
}

/** A reason to deny the call, or null to allow it. */
export type Guard = (call: ToolCall, context: GuardContext) => Promise<string | null> | string | null;

export const ASK_INSTEAD =
  "If this change is needed, don't work around the guard: open an Ask (an `autonomy:ask` issue) explaining what and why, and let the owner decide.";

export async function runHook(guard: Guard): Promise<void> {
  const env = process.env;
  if (env.AUTONOMY_RUN !== "1") return;
  let reason: string | null;
  try {
    const call = JSON.parse(readFileSync(0, "utf8")) as ToolCall;
    reason = await guard(call, { projectDir: env.CLAUDE_PROJECT_DIR || call.cwd || process.cwd(), env });
  } catch (error) {
    // A guard that can't decide denies: guardrails fail closed.
    reason = `The guard could not check this call (${error instanceof Error ? error.message : String(error)}), so it is denied.`;
  }
  if (reason) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
      }),
    );
  }
}

/** Run git in the project; null when git fails (e.g. a missing object). */
export function git(projectDir: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

export function currentBranch(projectDir: string): string {
  return (git(projectDir, ["branch", "--show-current"]) ?? "").trim();
}

/** The base every run starts from and merges into. */
export const BASE_REF = "origin/main";

/** "owner/repo" from the origin remote's URL. */
export function repoSlug(projectDir: string): string {
  // The URL as configured (get-url would apply insteadOf rewrites).
  const url = (git(projectDir, ["config", "--get", "remote.origin.url"]) ?? "").trim();
  const match = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  if (!match) throw new Error(`origin (${url || "none"}) is not a GitHub repository`);
  return match[1];
}
