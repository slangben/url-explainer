/**
 * The runner, run as a process the way systemd starts it, against a local
 * stand-in for the GitHub repo, the fake services and the stub `claude`.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startFakeServices, type FakeServices } from "./fake-services.ts";
import { assistantText, rateLimitEvent, result, scriptClaude, systemInit, type Run } from "./stub-claude/index.ts";
import type { RunLogLine, RunnerConfig } from "../runner.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const RUNNER = join(ROOT, "machinery/runner.ts");
const HOOKS = join(ROOT, "machinery/hooks");

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

const GITHUB_URL = "git@github.com:owner/repo.git";

/** The owner's repo, whose origin (GITHUB_URL) is a local bare repo, plus a state dir and config. */
function setup(config: Partial<RunnerConfig> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  const remote = join(dir, "remote.git");
  const repo = join(dir, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(dir, "init", "-q", "--bare", "-b", "main", remote);
  git(dir, "init", "-q", "-b", "main", repo);
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
    [`url.${remote}.insteadOf`, GITHUB_URL],
  ]) {
    git(repo, "config", key, value);
  }
  git(repo, "remote", "add", "origin", GITHUB_URL);
  writeFileSync(join(repo, "README.md"), "v1\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "v1");
  git(repo, "push", "-q", "origin", "main");

  const state = join(dir, "state");
  const configFile = join(dir, "runner.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      usageGate: true,
      usageLimit: 0.9,
      pingModel: "haiku",
      timeoutMinutes: 1,
      maxTurns: 50,
      stopGraceSeconds: 0.5,
      killGraceSeconds: 1,
      lockPollSeconds: 0.1,
      setup: [],
      ...config,
    } satisfies RunnerConfig),
  );

  /** Push a new commit to origin/main from elsewhere, as a merge would. */
  const advanceMain = (content: string) => {
    const other = join(dir, `clone-${Date.now()}`);
    git(dir, "clone", "-q", remote, other);
    for (const [key, value] of [["user.email", "t@e.com"], ["user.name", "T"], ["commit.gpgsign", "false"]]) git(other, "config", key, value);
    writeFileSync(join(other, "README.md"), content);
    git(other, "commit", "-q", "-am", content);
    git(other, "push", "-q", "origin", "main");
    return git(other, "rev-parse", "HEAD");
  };

  return {
    dir,
    repo,
    state,
    git,
    advanceMain,
    runLog(): RunLogLine[] {
      const file = join(state, "runs.jsonl");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    },
    transcript(index = 0): Record<string, unknown>[] {
      const files = readdirSync(join(state, "runs")).filter((f) => f.endsWith(".jsonl")).sort();
      return readFileSync(join(state, "runs", files[index]), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    },
    captures(): { runId: string; output: string }[] {
      return readdirSync(join(state, "runs"))
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) =>
          readFileSync(join(state, "runs", f), "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
            .filter((e) => e.type === "stub_capture")
            .map((e) => ({ runId: f.replace(/\.jsonl$/, ""), output: e.output as string })),
        );
    },
    /** Start the runner; resolves with its exit code and output. */
    start(args: string[], claude: ReturnType<typeof scriptClaude>, extraEnv: Record<string, string> = {}) {
      const child = spawn(process.execPath, [RUNNER, ...args], {
        env: {
          ...process.env,
          ...fake.env,
          ...claude.env,
          AUTONOMY_REPO: repo,
          AUTONOMY_STATE_DIR: state,
          AUTONOMY_CONFIG: configFile,
          ANTHROPIC_API_KEY: "sk-ant-must-not-leak",
          ...extraEnv,
        },
      });
      let output = "";
      child.stdout.on("data", (c) => (output += c));
      child.stderr.on("data", (c) => (output += c));
      const done = new Promise<{ code: number | null; output: string }>((r) => child.on("close", (code) => r({ code, output })));
      return { child, done };
    },
    run(args: string[], claude: ReturnType<typeof scriptClaude>) {
      return this.start(args, claude).done;
    },
  };
}

const ping = (fiveHour?: number, sevenDay?: number): Run => [
  { emit: systemInit("claude-haiku-5-5") },
  { emit: rateLimitEvent({ fiveHour, sevenDay }) },
  { emit: assistantText("OK") },
  { emit: result({ text: "OK" }) },
];
const work = (...steps: Run): Run => [{ emit: systemInit() }, ...steps, { emit: result({ text: "Fixed the thing. PR opened." }) }];

test("usage at 90% or more in the ping means no run", async () => {
  for (const [fiveHour, sevenDay] of [[0.9, 0.1], [0.2, 0.95]]) {
    const s = setup();
    const claude = scriptClaude([ping(fiveHour, sevenDay), work()]);

    const { code } = await s.run(["--loop", "fix", "--prompt", "Fix it"], claude);

    assert.equal(code, 0);
    assert.equal(claude.invocations().length, 1, "only the ping ran");
    const [line] = s.runLog();
    assert.equal(line.outcome, "skipped-usage");
    assert.match(line.note, /usage is at/);
    assert.deepEqual(line.peakUsage, { fiveHour, sevenDay });
    assert.equal(existsSync(join(s.state, "worktrees")), false, "no worktree was created");
  }
});

test("the ping is a one-line Haiku prompt that keeps no session and uses no API key", async () => {
  const s = setup();
  const claude = scriptClaude([ping(0.95, 0.1)]);
  await s.run(["--loop", "fix", "--prompt", "Fix it"], claude);
  const [call] = claude.invocations();
  assert.equal(call.args[0], "-p");
  for (const arg of ["--model", "haiku", "stream-json", "--verbose", "--no-session-persistence"]) assert.ok(call.args.includes(arg), arg);
  assert.equal(call.env.ANTHROPIC_API_KEY, undefined);
});

test("a ping without usage figures refuses the run (fail closed)", async () => {
  const s = setup();
  const claude = scriptClaude([ping(), work()]);
  await s.run(["--loop", "improve", "--prompt", "Improve"], claude);
  assert.equal(claude.invocations().length, 1);
  assert.equal(s.runLog()[0].outcome, "skipped-usage");
  assert.match(s.runLog()[0].note, /no usage figures/);
});

test("with the usage gate off, there is no ping", async () => {
  const s = setup({ usageGate: false });
  const claude = scriptClaude([work()]);
  await s.run(["--loop", "improve", "--prompt", "Improve"], claude);
  assert.equal(claude.invocations().length, 1);
  assert.equal(s.runLog()[0].outcome, "completed");
});

test("a run under the limit: claude -p in dontAsk mode with stream-json, in a worktree, logged", async () => {
  const s = setup();
  fake.respond("github", "GET", "/repos/owner/repo/pulls", (request) => ({
    body: request.query.head?.startsWith("owner:autonomy/fix-sentry-42-") ? [{ html_url: "https://github.com/owner/repo/pull/9" }] : [],
  }));
  const claude = scriptClaude([ping(0.3, 0.1), work({ emit: rateLimitEvent({ fiveHour: 0.5, sevenDay: 0.2 }) }, { capture: "git branch --show-current" })]);

  const { code } = await s.run(["--loop", "fix", "--item", "Sentry 42", "--skill", "fix-run", "--prompt", "Sentry issue 42"], claude);

  assert.equal(code, 0);
  const [, call] = claude.invocations();
  assert.deepEqual(call.args.slice(0, 2), ["-p", "/fix-run Sentry issue 42"]);
  for (const [flag, value] of [["--permission-mode", "dontAsk"], ["--output-format", "stream-json"], ["--max-turns", "50"]]) {
    assert.equal(call.args[call.args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(call.args.includes("--verbose"));
  assert.ok(!call.args.includes("--bare"));
  assert.equal(call.env.AUTONOMY_RUN, "1");
  assert.equal(call.env.ANTHROPIC_API_KEY, undefined);
  assert.match(call.cwd, /worktrees\/fix-/);
  assert.match(s.captures()[0].output, /^autonomy\/fix-sentry-42-\d{14}$/);

  const [line] = s.runLog();
  assert.equal(line.loop, "fix");
  assert.equal(line.item, "Sentry 42");
  assert.equal(line.outcome, "completed");
  assert.equal(line.pr, "https://github.com/owner/repo/pull/9");
  assert.ok(Date.parse(line.start) > 0);
  assert.equal(typeof line.durationSeconds, "number");
  assert.deepEqual(line.peakUsage, { fiveHour: 0.5, sevenDay: 0.2 });
  assert.equal(line.note, "Fixed the thing. PR opened.");

  assert.equal(existsSync(call.cwd), false, "the worktree is removed");
  assert.equal(s.git(s.repo, "branch", "--list", "autonomy/*"), "", "and its local branch");
});

test("usage reaching 90% mid-run raises the stop flag and stops the agent", async () => {
  const s = setup();
  const claude = scriptClaude([
    ping(0.5, 0.2),
    [
      { emit: systemInit() },
      { emit: rateLimitEvent({ fiveHour: 0.92, sevenDay: 0.3 }) },
      { sleep: 200 },
      // What the usage-stop hook reads at the next tool batch.
      { capture: 'cat "$AUTONOMY_STOP_FLAG"' },
      // An agent that doesn't stop is terminated after the grace period.
      { sleep: 60_000 },
      { emit: result() },
    ],
  ]);

  const { code } = await s.run(["--loop", "improve", "--prompt", "Improve"], claude);

  assert.equal(code, 0);
  assert.match(s.captures()[0].output, /92% of the 5-hour/);
  const [line] = s.runLog();
  assert.equal(line.outcome, "usage-stop");
  assert.deepEqual(line.peakUsage, { fiveHour: 0.92, sevenDay: 0.3 });
  assert.equal(existsSync(claude.invocations()[1].cwd), false);
});

test("the usage-stop hook ends the agent loop once the flag is up, and only then", () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-flag-"));
  const flag = join(dir, "run.stop");
  const hook = (env: Record<string, string>) =>
    spawnSync("node", [join(HOOKS, "usage-stop.ts")], { input: "{}", encoding: "utf8", env: { ...process.env, ...env } }).stdout;

  assert.equal(hook({ AUTONOMY_RUN: "1", AUTONOMY_STOP_FLAG: flag }), "");
  writeFileSync(flag, "92% of the 5-hour and 30% of the weekly window");
  const output = JSON.parse(hook({ AUTONOMY_RUN: "1", AUTONOMY_STOP_FLAG: flag }));
  assert.equal(output.continue, false);
  assert.match(output.stopReason, /92% of the 5-hour/);
  assert.equal(hook({ AUTONOMY_RUN: "", AUTONOMY_STOP_FLAG: flag }), "", "not outside Autonomy runs");
});

test("a timeout sends SIGTERM, still writes the run log line, and cleans up", async () => {
  const s = setup({ usageGate: false, timeoutMinutes: 0.01 });
  const claude = scriptClaude([[{ emit: systemInit() }, { sleep: 60_000 }, { emit: result() }]]);

  const startedAt = Date.now();
  const { code } = await s.run(["--loop", "fix", "--prompt", "Fix it"], claude);

  assert.ok(Date.now() - startedAt < 10_000, "it didn't wait for the agent");
  assert.equal(code, 1);
  const [line] = s.runLog();
  assert.equal(line.outcome, "timeout");
  assert.equal(existsSync(claude.invocations()[0].cwd), false);
  assert.equal(s.git(s.repo, "worktree", "list").split("\n").length, 1);
});

test("stopping the runner (systemd stop) stops claude, logs and cleans up", async () => {
  const s = setup({ usageGate: false });
  const claude = scriptClaude([[{ emit: systemInit() }, { sleep: 60_000 }]]);
  const runner = s.start(["--loop", "improve", "--prompt", "Improve"], claude);
  while (claude.invocations().length === 0) await sleep(50);
  await sleep(200);
  runner.child.kill("SIGTERM");

  await runner.done;
  assert.equal(s.runLog()[0].outcome, "interrupted");
  assert.equal(existsSync(claude.invocations()[0].cwd), false);
});

test("stopping a run that is still waiting for the lock logs it as interrupted, at once", async () => {
  const s = setup({ usageGate: false });
  const claude = scriptClaude([[{ emit: systemInit() }, { sleep: 3000 }, { emit: result() }]]);
  const holder = s.start(["--loop", "improve", "--prompt", "holds the lock"], claude);
  while (claude.invocations().length === 0) await sleep(20);
  const waiter = s.start(["--loop", "improve", "--prompt", "waits"], claude);
  await sleep(300);

  const stoppedAt = Date.now();
  waiter.child.kill("SIGTERM");
  await waiter.done;

  assert.ok(Date.now() - stoppedAt < 1500, "it stopped waiting");
  assert.deepEqual(
    s.runLog().map((l) => [l.outcome, l.note]),
    [["interrupted", "stopped while waiting for the lock"]],
  );
  await holder.done;
  assert.equal(claude.invocations().length, 1, "the stopped run never started claude");
});

test("a failing usage ping, e.g. no claude on PATH, is logged as failed", async () => {
  const s = setup();
  const claude = scriptClaude([ping(0.1, 0.1)]);
  await s.start(["--loop", "fix", "--prompt", "Fix it"], claude, { PATH: "/usr/bin:/bin" }).done;
  const [line] = s.runLog();
  assert.equal(line.outcome, "failed");
  assert.match(line.note, /runner error: .*ENOENT/);
});

test("a run without a prompt is logged as failed", async () => {
  const s = setup({ usageGate: false });
  await s.run(["--loop", "noprompt"], scriptClaude([]));
  assert.match(s.runLog()[0].note, /no prompt/);
});

test("hitting the turn limit is logged as such", async () => {
  const s = setup({ usageGate: false });
  const claude = scriptClaude([[{ emit: { type: "result", subtype: "error_max_turns", is_error: true, result: "" } }, { exit: 1 }]]);
  await s.run(["--loop", "fix", "--prompt", "Fix it"], claude);
  assert.equal(s.runLog()[0].outcome, "max-turns");
});

test("a failing run, or a failing setup step, is logged as failed and cleaned up", async () => {
  const s = setup({ usageGate: false });
  await s.run(["--loop", "fix", "--prompt", "Fix it"], scriptClaude([[{ emit: result({ isError: true, text: "API Error" }) }, { exit: 1 }]]));
  assert.equal(s.runLog()[0].outcome, "failed");

  const t = setup({ usageGate: false, setup: ["false"] });
  const claude = scriptClaude([work()]);
  await t.run(["--loop", "fix", "--prompt", "Fix it"], claude);
  assert.equal(t.runLog()[0].outcome, "failed");
  assert.match(t.runLog()[0].note, /runner error/);
  assert.equal(claude.invocations().length, 0);
  assert.equal(t.git(t.repo, "worktree", "list").split("\n").length, 1);
});

test("every run gets a fresh worktree from origin/main", async () => {
  const s = setup({ usageGate: false });
  const state = "git rev-parse HEAD; git status --porcelain; ls";
  const claude = scriptClaude([[{ capture: state }, { capture: "echo scratch > left-behind.txt && git add -A && git commit -qm wip" }, { emit: result() }], [{ capture: state }, { emit: result() }]]);

  await s.run(["--loop", "fix", "--prompt", "one"], claude);
  const newMain = s.advanceMain("v2\n");
  await s.run(["--loop", "fix", "--prompt", "two"], claude);

  const second = s.captures().filter((c) => c.output.includes("README.md")).at(-1)!.output.split("\n");
  assert.equal(second[0], newMain, "it starts at the new origin/main");
  assert.deepEqual(second.slice(1), ["README.md"], "clean, with nothing left from the first run");
  const [first, next] = claude.invocations();
  assert.notEqual(first.cwd, next.cwd);
});

test("two concurrent runs never overlap, and a waiting Fix run goes ahead of a waiting Improve run", async () => {
  const s = setup({ usageGate: false });
  const timed = (ms: number): Run => [{ capture: 'echo "start $(date +%s%N)"' }, { sleep: ms }, { capture: 'echo "end $(date +%s%N)"' }, { emit: result() }];
  const claude = scriptClaude([timed(1500), timed(300)]);

  const first = s.start(["--loop", "improve", "--prompt", "first"], claude);
  while (claude.invocations().length === 0) await sleep(20);
  const improve = s.start(["--loop", "improve", "--prompt", "second"], claude);
  await sleep(300);
  const fix = s.start(["--loop", "fix", "--prompt", "urgent"], claude);
  await Promise.all([first.done, improve.done, fix.done]);

  const prompts = claude.invocations().map((c) => c.args[1]);
  assert.deepEqual(prompts, ["first", "urgent", "second"]);

  const spans = new Map<string, { start?: bigint; end?: bigint }>();
  for (const { runId, output } of s.captures()) {
    const [what, ns] = output.split(" ");
    const span = spans.get(runId) ?? {};
    span[what as "start" | "end"] = BigInt(ns);
    spans.set(runId, span);
  }
  const ordered = [...spans.values()].sort((a, b) => Number(a.start! - b.start!));
  assert.equal(ordered.length, 3);
  for (let i = 1; i < ordered.length; i++) assert.ok(ordered[i].start! > ordered[i - 1].end!, "runs overlapped");
});

test("the unit template passes systemd-analyze verify, loads the secrets and drops any API key", () => {
  const unit = join(ROOT, "machinery/systemd/autonomy-run@.service");
  const dir = mkdtempSync(join(tmpdir(), "units-"));
  copyFileSync(unit, join(dir, "autonomy-run@improve.service"));
  const verify = spawnSync("systemd-analyze", ["--user", "verify", join(dir, "autonomy-run@improve.service")], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stderr, "");

  const text = readFileSync(unit, "utf8");
  assert.match(text, /^EnvironmentFile=%h\/\.config\/autonomy\/env$/m);
  assert.match(text, /^UnsetEnvironment=.*\bANTHROPIC_API_KEY\b/m);
  assert.match(text, /^ExecStart=.* machinery\/runner\.ts --loop %i$/m);
});
