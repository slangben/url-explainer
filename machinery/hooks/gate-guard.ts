/**
 * Gate-guard (PreToolUse on Edit, Write, MultiEdit, NotebookEdit and Bash):
 * denies changes that weaken a Gate (see gate-files.ts) and tells the agent to
 * raise an Ask instead.
 *
 * File tools are judged exactly: the file's content before and after the edit.
 * Bash can't be judged that way, so a command that mentions a guarded file and
 * could write is denied outright; edits to Gate definition files go through
 * the file tools. The merge-guard re-checks the whole PR diff as the backstop.
 */
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { ASK_INSTEAD, BASE_REF, git, runHook, type Guard } from "./hook.ts";
import { declaresDesignChange, guardedPathsMentioned, ruleFor, weakenings } from "./gate-files.ts";
import { simpleCommands } from "./shell.ts";

export const gateGuard: Guard = (call, { projectDir }) => {
  const designChange = () => declaresDesignChange(git(projectDir, ["log", `${BASE_REF}..HEAD`, "--format=%B"]) ?? "");

  if (call.tool_name === "Bash") {
    const reasons = bashWeakenings(String(call.tool_input.command ?? ""), designChange);
    return reasons.length ? deny(reasons) : null;
  }

  const filePath = call.tool_input.file_path ?? call.tool_input.notebook_path;
  if (typeof filePath !== "string") return null;
  const absolute = resolve(projectDir, filePath);
  const path = relative(projectDir, absolute);
  if (path.startsWith("..")) return null;

  const before = existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
  const after = afterEdit(call.tool_name, call.tool_input, before);
  if (after === undefined) {
    return ruleFor(path) ? deny([`${path} is a guarded file, and ${call.tool_name} can't be checked.`]) : null;
  }
  const reasons = weakenings(path, before, after, { designChange: designChange() });
  return reasons.length ? deny(reasons) : null;
};

/** The file's content after the tool call; undefined when it can't be worked out. */
function afterEdit(tool: string, input: Record<string, unknown>, before: string | null): string | undefined {
  if (tool === "Write") return String(input.content ?? "");
  const edits =
    tool === "Edit" ? [input] : tool === "MultiEdit" && Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : undefined;
  if (!edits) return undefined;
  let text = before ?? "";
  for (const edit of edits) {
    const oldString = String(edit.old_string ?? "");
    const newString = String(edit.new_string ?? "");
    text = edit.replace_all ? text.split(oldString).join(newString) : text.replace(oldString, () => newString);
  }
  return text;
}

const WRITERS = new Set([
  "tee", "mv", "cp", "rm", "rmdir", "unlink", "truncate", "dd", "ln", "chmod", "touch", "install", "rsync",
  "patch", "ed", "ex", "vi", "vim", "nano", "xargs",
]);
const GIT_WRITERS = new Set(["checkout", "restore", "rm", "mv", "apply", "am", "stash"]);
const SCRIPTING = new Set(["node", "python", "python3", "ruby", "perl", "awk", "gawk"]);

function writes(command: string): boolean {
  // A redirection into a file (not into another descriptor or /dev/null).
  for (const match of command.matchAll(/(?:^|[^&>=<\-\d])\d?>>?\s*([^\s;&|)]+)/g)) {
    if (!match[1].startsWith("&") && match[1] !== "/dev/null") return true;
  }
  return simpleCommands(command).some(([program, ...args]) => {
    const name = program.split("/").pop() ?? "";
    if (WRITERS.has(name)) return true;
    if (name === "sed") return args.some((a) => /^(-i|--in-place)/.test(a) || /^-[a-zA-Z]*i/.test(a));
    if (name === "find") return args.some((a) => ["-delete", "-exec", "-execdir", "-fprint"].includes(a));
    if (name === "git") return args.some((a) => GIT_WRITERS.has(a));
    // Inline code (or code on stdin) can write anything; running a script file is judged by its own calls.
    if (SCRIPTING.has(name)) return args.length === 0 || args.some((a) => /^(-|-e|--eval|-c|-p|-pi|-i|-n)$/.test(a) || /^-[a-z]*[ei]/.test(a)) || name.endsWith("awk");
    return false;
  });
}

function bashWeakenings(command: string, designChange: () => boolean): string[] {
  const reasons: string[] = [];
  const writing = writes(command);

  const mentioned = guardedPathsMentioned(command).filter((m) => m !== "__snapshots__" || !designChange());
  if (writing && mentioned.length > 0) {
    reasons.push(
      `This command mentions ${mentioned.map((m) => `\`${m}\``).join(", ")} and could change it. Read guarded files with a separate read-only command, and add to Gate definition files with the Edit tool (pure additions only).`,
    );
  }
  if (writing && /\.(skip|fixme|only)\b|\.fail\s*\(|\bretries\b/.test(command)) {
    reasons.push("This command could add skip, fixme, only or fail markers, or retries, to tests. Edit tests with the Edit tool.");
  }
  const updatesSnapshots = simpleCommands(command).some(
    (words) =>
      words.some((w) => /playwright|^gates$|gates\.sh/.test(w)) && words.some((w) => w === "--update-snapshots" || w === "-u" || w.startsWith("--update-snapshots=")),
  );
  if (updatesSnapshots && !designChange()) {
    reasons.push(
      "Updating snapshot baselines needs a declared Design change: commit with a `Design-change: yes` trailer first (and label the PR `design-change`).",
    );
  }
  return reasons;
}

function deny(reasons: string[]): string {
  return `Gate-guard: this would weaken a Gate.\n- ${reasons.join("\n- ")}\n${ASK_INSTEAD}`;
}

if (import.meta.main) await runHook(gateGuard);
