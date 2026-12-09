/**
 * Run a guard hook the way Claude Code does: as a process with the tool call as
 * JSON on stdin, in a project directory. A deny is a PreToolUse decision on
 * stdout; an allow is no output.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const HOOKS_DIR = resolve(import.meta.dirname, "../../hooks");

export interface Verdict {
  decision: "allow" | "deny";
  reason: string;
  /** The raw output, to check the protocol. */
  stdout: string;
  code: number | null;
}

export type GuardName = "gate-guard" | "merge-guard" | "label-guard" | "branch-guard";

export function runGuard(
  guard: GuardName,
  call: { tool_name: string; tool_input: Record<string, unknown> },
  { projectDir, env = {} }: { projectDir: string; env?: Record<string, string> },
): Promise<Verdict> {
  return runCommand("node", [join(HOOKS_DIR, `${guard}.ts`)], JSON.stringify({ ...call, cwd: projectDir, hook_event_name: "PreToolUse" }), {
    cwd: projectDir,
    env: { ...process.env, AUTONOMY_RUN: "1", CLAUDE_PROJECT_DIR: projectDir, ...env },
  });
}

export function runCommand(
  program: string,
  args: string[],
  stdin: string,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<Verdict> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(program, args, options);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`hook exited ${code}: ${stderr}`));
      if (!stdout) return resolvePromise({ decision: "allow", reason: "", stdout, code });
      const output = JSON.parse(stdout).hookSpecificOutput;
      resolvePromise({ decision: output.permissionDecision, reason: output.permissionDecisionReason, stdout, code });
    });
    // A hook may exit without reading its input (outside Autonomy runs it does).
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(stdin);
  });
}

export const bash = (command: string) => ({ tool_name: "Bash", tool_input: { command } });
export const edit = (file_path: string, old_string: string, new_string: string) => ({
  tool_name: "Edit",
  tool_input: { file_path, old_string, new_string },
});
export const write = (file_path: string, content: string) => ({ tool_name: "Write", tool_input: { file_path, content } });

/**
 * A throwaway repo shaped like the real one: `main` with these files, pushed as
 * `origin/main` (origin is the GitHub repo owner/repo), and a checked-out
 * agent branch.
 */
export function makeRepo(files: Record<string, string>, { branch = "autonomy/fix-test" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "guard-repo-"));
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  run("init", "-q", "-b", "main");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  run("config", "commit.gpgsign", "false");
  run("remote", "add", "origin", "git@github.com:owner/repo.git");
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  for (const [path, content] of Object.entries(files)) put(path, content);
  run("add", "-A");
  run("commit", "-q", "--allow-empty", "-m", "base");
  // origin is GitHub by URL, rewritten to a local bare repo.
  const remote = `${dir}.remote.git`;
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  run("config", `url.${remote}.insteadOf`, "git@github.com:owner/repo.git");
  run("push", "-q", "origin", "main");
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("checkout", "-q", "-b", branch);

  return {
    dir,
    git: run,
    put,
    /** Commit every change on the current branch, returning the commit's SHA. */
    commit(message: string, changes: Record<string, string> = {}) {
      for (const [path, content] of Object.entries(changes)) put(path, content);
      run("add", "-A");
      run("commit", "-q", "--allow-empty", "-m", message);
      return run("rev-parse", "HEAD");
    },
  };
}
