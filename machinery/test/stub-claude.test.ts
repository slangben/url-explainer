import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { assistantText, rateLimitEvent, result, scriptClaude, systemInit } from "./stub-claude/index.ts";

/** Run `claude` from PATH, as the machinery will, and collect what it printed. */
function runClaude(args: string[], env: Record<string, string>, { killAfterMs }: { killAfterMs?: number } = {}) {
  return new Promise<{ code: number | null; events: Record<string, unknown>[]; stderr: string }>((resolve, reject) => {
    const child = spawn("claude", args, { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    if (killAfterMs !== undefined) setTimeout(() => child.kill("SIGTERM"), killAfterMs);
    child.on("close", (code) =>
      resolve({ code, events: stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line)), stderr }),
    );
  });
}

test("the stub claude on PATH emits its scripted stream-json events, rate_limit_event included", async () => {
  const claude = scriptClaude([
    [
      { emit: systemInit() },
      { emit: assistantText("pong") },
      { emit: rateLimitEvent({ fiveHour: 0.42, sevenDay: 0.91 }) },
      { emit: result({ text: "pong" }) },
    ],
  ]);

  const run = await runClaude(["-p", "ping", "--output-format", "stream-json", "--verbose"], claude.env);

  assert.equal(run.code, 0);
  assert.deepEqual(
    run.events.map((e) => e.type),
    ["system", "assistant", "rate_limit_event", "result"],
  );
  const info = run.events[2].rate_limit_info as {
    status: string;
    unifiedWindows: { five_hour: { utilization: number }; seven_day: { utilization: number } };
  };
  assert.equal(info.status, "allowed");
  assert.equal(info.unifiedWindows.five_hour.utilization, 0.42);
  assert.equal(info.unifiedWindows.seven_day.utilization, 0.91);
});

test("a rate_limit_event can leave out the utilisation windows", async () => {
  const claude = scriptClaude([[{ emit: rateLimitEvent() }]]);
  const run = await runClaude(["-p", "ping"], claude.env);
  assert.equal((run.events[0].rate_limit_info as Record<string, unknown>).unifiedWindows, undefined);
});

test("each call plays the next run, and the last run repeats", async () => {
  const claude = scriptClaude([
    [{ emit: assistantText("first") }],
    [{ emit: assistantText("second") }, { stderr: "oops" }, { exit: 1 }],
  ]);

  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await runClaude(["-p", `call ${i}`], claude.env));

  const texts = runs.map((r) => (r.events[0].message as { content: { text: string }[] }).content[0].text);
  assert.deepEqual(texts, ["first", "second", "second"]);
  assert.deepEqual(
    runs.map((r) => r.code),
    [0, 1, 1],
  );
  assert.equal(runs[1].stderr, "oops");
});

test("the stub records how it was called", async () => {
  const claude = scriptClaude([[{ emit: result() }]]);
  await runClaude(["-p", "/fix-run", "--permission-mode", "dontAsk"], { ...claude.env, MARKER: "set" });

  const [call] = claude.invocations();
  assert.deepEqual(call.args, ["-p", "/fix-run", "--permission-mode", "dontAsk"]);
  assert.equal(call.cwd, process.cwd());
  assert.equal(call.env.MARKER, "set");
});

test("SIGTERM during a long step exits with 143, like claude -p", async () => {
  const claude = scriptClaude([[{ emit: systemInit() }, { sleep: 60_000 }, { emit: result() }]]);
  const run = await runClaude(["-p", "long task"], claude.env, { killAfterMs: 500 });
  assert.equal(run.code, 143);
  assert.deepEqual(
    run.events.map((e) => e.type),
    ["system"],
  );
});

test("a result event can report an error", async () => {
  const claude = scriptClaude([[{ emit: result({ isError: true, text: "You've hit your session limit" }) }, { exit: 1 }]]);
  const run = await runClaude(["-p", "x"], claude.env);
  assert.equal(run.code, 1);
  assert.equal(run.events[0].is_error, true);
});

test("the stub refuses to run without a script", async () => {
  const claude = scriptClaude([]);
  const run = await runClaude(["-p", "x"], { PATH: claude.env.PATH, STUB_CLAUDE_DIR: "" });
  assert.equal(run.code, 2);
  assert.match(run.stderr, /STUB_CLAUDE_DIR/);
});
