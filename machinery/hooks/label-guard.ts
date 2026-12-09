/**
 * Label-guard (PreToolUse on Bash): `autonomy:vetoed` is the owner's veto, so
 * the agent may read it but never set it: no adding it (or removing it), no
 * creating issues or PRs with it, no editing the label itself.
 */
import { ASK_INSTEAD, runHook, type Guard } from "./hook.ts";
import { ghApiMutates, simpleCommands } from "./shell.ts";

const VETOED = /autonomy(:|%3A)vetoed/i;
const READ_ONLY = new Set(["list", "view", "status", "search", "diff", "checks"]);

export const labelGuard: Guard = (call) => {
  if (call.tool_name !== "Bash") return null;
  for (const [program, group, action, ...rest] of simpleCommands(String(call.tool_input.command ?? ""))) {
    if (program !== "gh" || ![group, action, ...rest].some((w) => w !== undefined && VETOED.test(w))) continue;
    const readOnly =
      group === "api" ? !ghApiMutates([action, ...rest]) : group === "search" || READ_ONLY.has(action ?? "");
    if (!readOnly) {
      return `Label-guard: \`autonomy:vetoed\` is the owner's veto; only the owner sets or removes it. ${ASK_INSTEAD}`;
    }
  }
  return null;
};

if (import.meta.main) await runHook(labelGuard);
