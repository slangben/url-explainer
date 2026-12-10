/**
 * The project settings wire each guard into Claude Code, and hold the explicit
 * allow list runs use in `dontAsk` mode. The hook commands are run here
 * exactly as Claude Code runs them: through a shell, with CLAUDE_PROJECT_DIR
 * set and the tool call on stdin.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bash, makeRepo, runCommand, write } from "./harness.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const settings = JSON.parse(readFileSync(join(ROOT, ".claude/settings.json"), "utf8")) as {
  permissions: { allow: string[]; defaultMode?: string; deny?: string[] };
  hooks: {
    PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[];
    PostToolBatch: { hooks: { type: string; command: string }[] }[];
  };
};

function hookCommands(tool: string): string[] {
  return settings.hooks.PreToolUse.filter((entry) => new RegExp(`^(${entry.matcher})$`).test(tool)).flatMap((entry) =>
    entry.hooks.map((hook) => hook.command),
  );
}

/** Run every hook wired for this tool call, as Claude Code would, from the real repo's hooks. */
async function runWiredHooks(call: { tool_name: string; tool_input: Record<string, unknown> }, projectDir: string, env: Record<string, string>) {
  const commands = hookCommands(call.tool_name);
  // The hooks run from the project, so point their path at this repo's hooks.
  const results = [];
  for (const command of commands) {
    results.push(
      await runCommand("sh", ["-c", command.replaceAll("$CLAUDE_PROJECT_DIR", ROOT)], JSON.stringify({ ...call, cwd: projectDir }), {
        cwd: projectDir,
        env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, ...env },
      }),
    );
  }
  return results;
}

test("every guard is wired: the Gate-guard on file edits and Bash, the others on Bash", () => {
  const guards = (tool: string) => hookCommands(tool).map((c) => c.match(/hooks\/([\w-]+)\.ts/)?.[1]);
  for (const tool of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) assert.deepEqual(guards(tool), ["gate-guard"], tool);
  assert.deepEqual(guards("Bash"), ["gate-guard", "merge-guard", "label-guard", "branch-guard"]);
  assert.deepEqual(guards("Read"), []);
});

test("the wired hooks deny in an Autonomy run", async () => {
  const repo = makeRepo({ "scripts/gates.sh": "eslint\n" });
  const [gateGuard] = await runWiredHooks(write(join(repo.dir, "scripts/gates.sh"), "true\n"), repo.dir, { AUTONOMY_RUN: "1" });
  assert.equal(gateGuard.decision, "deny");

  const bashResults = await runWiredHooks(bash("gh issue edit 5 --add-label autonomy:vetoed"), repo.dir, { AUTONOMY_RUN: "1" });
  assert.deepEqual(
    bashResults.map((r) => r.decision),
    ["allow", "allow", "deny", "allow"],
  );
});

test("the wired hooks stay out of the owner's own sessions", async () => {
  const repo = makeRepo({ "scripts/gates.sh": "eslint\n" });
  const results = await runWiredHooks(bash("sed -i s/eslint/true/ scripts/gates.sh && git push origin main"), repo.dir, { AUTONOMY_RUN: "" });
  for (const result of results) assert.equal(result.stdout, "");
});

test("a wired hook that crashes blocks the call (exit 2), rather than letting it through", () => {
  const repo = makeRepo({ "README.md": "x\n" });
  for (const command of hookCommands("Bash")) {
    // Point the hook at a missing script, so node fails.
    const result = spawnSync("sh", ["-c", command.replaceAll("$CLAUDE_PROJECT_DIR", join(repo.dir, "missing"))], {
      input: JSON.stringify(bash("ls")),
      env: { ...process.env, AUTONOMY_RUN: "1" },
      encoding: "utf8",
    });
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /failed, so the call is blocked/);
  }
});

test("the usage-stop hook is wired after each tool batch, and only acts in Autonomy runs", () => {
  const commands = settings.hooks.PostToolBatch.flatMap((entry) => entry.hooks.map((hook) => hook.command));
  assert.equal(commands.length, 1);
  assert.match(commands[0], /machinery\/hooks\/usage-stop\.ts/);
  assert.match(commands[0], /^test "\$AUTONOMY_RUN" = 1 \|\| exit 0;/);
});

test("the settings hold an explicit allow list, with no catch-all and no default mode", () => {
  const { allow } = settings.permissions;
  assert.ok(allow.length > 0);
  for (const rule of allow) assert.doesNotMatch(rule, /^Bash(\(\*\))?$/, "no rule allows every command");
  for (const needed of ["Bash(git *)", "Bash(gh *)", "Bash(yarn *)", "Bash(scripts/gates.sh*)", "Edit(/**)", "Read(/**)"]) {
    assert.ok(allow.includes(needed), needed);
  }
  // The runner passes --permission-mode dontAsk; a default here would change the owner's sessions.
  assert.equal(settings.permissions.defaultMode, undefined);
});

test("the merging switch says on or off (it started off; the owner turned it on at Switch-on, #44)", () => {
  assert.match(readFileSync(join(ROOT, "autonomy/merging"), "utf8"), /^(on|off)\n$/);
});

test("the Owner rules file starts with the first rule", () => {
  assert.match(readFileSync(join(ROOT, "autonomy/owner-rules.md"), "utf8"), /^1\. The site stays free and without ads\.$/m);
});

test("the project instructions stay under about 200 lines and include the Owner rules", () => {
  const instructions = readFileSync(join(ROOT, "CLAUDE.md"), "utf8");
  assert.ok(instructions.split("\n").length <= 200);
  assert.match(instructions, /^@autonomy\/owner-rules\.md$/m);
});
