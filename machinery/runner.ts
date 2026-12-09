/**
 * The runner: one Claude run of the Autonomy system, end to end. Started by a
 * systemd unit (or by the signal poller, for Fix runs):
 *
 *   node machinery/runner.ts --loop <fix|improve|retro|report> [--item <id>]
 *     [--skill <name>] [--prompt <text> | --prompt-file <path>]
 *
 * It takes the shared lock (Fix runs first), checks Claude usage with a
 * one-line ping (refusing at ≥90% of either window), creates a fresh worktree
 * from origin/main, runs `claude -p` in dontAsk mode with stream-json output,
 * stops the agent if usage reaches 90% mid-run, enforces the timeout and the
 * turn limit, appends a line to the run log, and removes the worktree.
 *
 * Settings come from autonomy/runner.json (the run caps; AUTONOMY_CONFIG
 * overrides its path). State lives in AUTONOMY_STATE_DIR (default
 * ~/.local/state/autonomy): the locks, runs.jsonl, and each run's transcript
 * and stop flag in runs/.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { acquireRunLock } from "./runner/lock.ts";
import { claudeEnv, isOver, peak, startClaude, usageOf, type ResultEvent, type Usage } from "./runner/claude.ts";
import { stateDir as defaultStateDir } from "./hooks/merge-guard.ts";
import { repoSlug } from "./hooks/hook.ts";
import { github } from "./services/github.ts";

const MACHINERY_ROOT = resolve(import.meta.dirname, "..");

export interface RunnerConfig {
  usageGate: boolean;
  usageLimit: number;
  pingModel: string;
  timeoutMinutes: number;
  maxTurns: number;
  stopGraceSeconds: number;
  killGraceSeconds: number;
  lockPollSeconds: number;
  setup: string[];
}

export type Outcome =
  | "completed"
  | "failed"
  | "max-turns"
  | "timeout"
  | "usage-stop"
  | "skipped-usage"
  | "interrupted";

export interface RunLogLine {
  loop: string;
  item: string | null;
  outcome: Outcome;
  pr: string | null;
  start: string;
  durationSeconds: number;
  peakUsage: { fiveHour: number | null; sevenDay: number | null } | null;
  note: string;
}

const log = (message: string) => console.log(`[runner] ${message}`);

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      loop: { type: "string" },
      item: { type: "string" },
      skill: { type: "string" },
      prompt: { type: "string" },
      "prompt-file": { type: "string" },
    },
  });
  const loop = values.loop;
  if (!loop || !/^[a-z]+$/.test(loop)) throw new Error("--loop <name> is required (fix, improve, retro or report)");

  const env = process.env;
  const config = JSON.parse(readFileSync(env.AUTONOMY_CONFIG || join(MACHINERY_ROOT, "autonomy/runner.json"), "utf8")) as RunnerConfig;
  const state = defaultStateDir(env);
  const repo = env.AUTONOMY_REPO || dirname(git(MACHINERY_ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"));

  const started = new Date();
  const runId = `${loop}-${started.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${process.pid}`;
  mkdirSync(join(state, "runs"), { recursive: true });
  const transcript = join(state, "runs", `${runId}.jsonl`);
  const stopFlag = join(state, "runs", `${runId}.stop`);
  let peakUsage: Usage | null = null;

  const finish = (outcome: Outcome, extra: { pr?: string | null; note?: string } = {}) => {
    const line: RunLogLine = {
      loop,
      item: values.item ?? null,
      outcome,
      pr: extra.pr ?? null,
      start: started.toISOString(),
      durationSeconds: Math.round((Date.now() - started.getTime()) / 1000),
      peakUsage: peakUsage ? { fiveHour: peakUsage.fiveHour ?? null, sevenDay: peakUsage.sevenDay ?? null } : null,
      note: (extra.note ?? "").trim().slice(0, 500),
    };
    appendFileSync(join(state, "runs.jsonl"), JSON.stringify(line) + "\n");
    log(`${runId}: ${outcome}`);
    return ["completed", "skipped-usage", "usage-stop"].includes(outcome) ? 0 : 1;
  };

  // systemd stops the unit with SIGTERM: pass it on, then log and clean up.
  let interrupted = false;
  let onInterrupt = () => {};
  const waiting = new AbortController();
  process.on("SIGTERM", () => {
    interrupted = true;
    waiting.abort();
    onInterrupt();
  });
  const errorNote = (error: unknown) => `runner error: ${error instanceof Error ? error.message : error}`;

  let prompt: string;
  try {
    prompt = buildPrompt(loop, values);
  } catch (error) {
    return finish("failed", { note: errorNote(error) });
  }

  log(`${runId}: waiting for the lock`);
  let lock;
  try {
    lock = await acquireRunLock(state, loop, { pollMs: config.lockPollSeconds * 1000, signal: waiting.signal });
  } catch (error) {
    return finish(interrupted ? "interrupted" : "failed", { note: interrupted ? "stopped while waiting for the lock" : errorNote(error) });
  }
  try {
    if (config.usageGate) {
      let ping;
      try {
        ping = await usagePing(config, state, env);
      } catch (error) {
        return finish("failed", { note: errorNote(error) });
      }
      peakUsage = ping.usage;
      if (ping.refusal) {
        log(`${runId}: not starting, ${ping.refusal}`);
        return finish("skipped-usage", { note: ping.refusal });
      }
    }

    const branch = `autonomy/${loop}-${slug(values.item)}${started.toISOString().replace(/\D/g, "").slice(0, 14)}`;
    const worktree = join(state, "worktrees", runId);
    try {
      git(repo, "fetch", "-q", "origin", "main");
      git(repo, "worktree", "add", "-q", "-b", branch, worktree, "origin/main");
      log(`${runId}: worktree ${worktree} on ${branch}`);
      if (config.setup.length) execFileSync(config.setup[0], config.setup.slice(1), { cwd: worktree, stdio: "inherit", env });

      let timedOut = false;
      let usageStopped = false;
      const run = startClaude(
        ["-p", prompt, "--permission-mode", "dontAsk", "--output-format", "stream-json", "--verbose", "--max-turns", String(config.maxTurns)],
        {
          cwd: worktree,
          env: claudeEnv(env, { AUTONOMY_RUN: "1", AUTONOMY_STOP_FLAG: stopFlag, AUTONOMY_RUN_ID: runId }),
          transcript,
          onEvent(event) {
            const usage = usageOf(event);
            if (!usage) return;
            peakUsage = peak(peakUsage, usage);
            if (!usageStopped && isOver(usage, config.usageLimit)) {
              usageStopped = true;
              log(`${runId}: usage reached ${describe(usage)}, stopping the agent`);
              // The usage-stop hook ends the agent loop at its next tool batch; terminate if it hasn't by then.
              writeFileSync(stopFlag, describe(usage));
              setTimeout(() => terminate(), config.stopGraceSeconds * 1000).unref();
            }
          },
        },
      );
      const terminate = () => {
        run.kill("SIGTERM");
        setTimeout(() => run.kill("SIGKILL"), config.killGraceSeconds * 1000).unref();
      };
      onInterrupt = terminate;
      if (interrupted) terminate();
      const timeout = setTimeout(() => {
        timedOut = true;
        log(`${runId}: timed out after ${config.timeoutMinutes} minutes`);
        terminate();
      }, config.timeoutMinutes * 60_000);
      const { code, result } = await run.done;
      clearTimeout(timeout);

      const outcome = outcomeOf({ interrupted, timedOut, usageStopped, code, result });
      return finish(outcome, { pr: await pullRequestFor(repo, branch, env), note: result?.result ?? "" });
    } catch (error) {
      return finish(interrupted ? "interrupted" : "failed", { note: errorNote(error) });
    } finally {
      for (const args of [["worktree", "remove", "--force", worktree], ["branch", "-q", "-D", branch]]) {
        try {
          git(repo, ...args);
        } catch {
          // Nothing to clean up (the step that would have created it failed).
        }
      }
      rmSync(stopFlag, { force: true });
    }
  } finally {
    await lock.release();
  }
}

function outcomeOf(run: {
  interrupted: boolean;
  timedOut: boolean;
  usageStopped: boolean;
  code: number | null;
  result: ResultEvent | null;
}): Outcome {
  if (run.interrupted) return "interrupted";
  if (run.timedOut) return "timeout";
  if (run.usageStopped) return "usage-stop";
  if (run.result?.subtype === "error_max_turns") return "max-turns";
  if (run.code === 0 && run.result && !run.result.is_error) return "completed";
  return "failed";
}

/**
 * The usage pre-flight: a one-line Haiku ping, read for its rate_limit_event.
 * Refuses at the limit, and when the figures are missing (fail closed; turn
 * the gate off in runner.json if setup-token runs never report them).
 */
async function usagePing(config: RunnerConfig, state: string, env: NodeJS.ProcessEnv) {
  let usage: Usage | null = null;
  const ping = startClaude(
    ["-p", "Reply with the single word OK.", "--model", config.pingModel, "--output-format", "stream-json", "--verbose", "--max-turns", "1", "--no-session-persistence"],
    { cwd: state, env: claudeEnv(env), onEvent: (event) => (usage = peak(usage, usageOf(event))) },
  );
  const { code } = await ping.done;
  const seen = usage as Usage | null;
  let refusal: string | null = null;
  if (seen && isOver(seen, config.usageLimit)) refusal = `usage is at ${describe(seen)}`;
  else if (!seen || seen.fiveHour === undefined || seen.sevenDay === undefined) refusal = `the usage ping (exit ${code}) reported no usage figures`;
  return { usage: seen, refusal };
}

function describe(usage: Usage): string {
  const pct = (n?: number) => (n === undefined ? "?" : `${Math.round(n * 100)}%`);
  return `${pct(usage.fiveHour)} of the 5-hour and ${pct(usage.sevenDay)} of the weekly window${usage.rejected ? " (rejected)" : ""}`;
}

function buildPrompt(loop: string, values: { skill?: string; prompt?: string; "prompt-file"?: string }): string {
  const file = values["prompt-file"] ?? join(MACHINERY_ROOT, "autonomy", "prompts", `${loop}.md`);
  const text = values.prompt ?? (existsSync(file) ? readFileSync(file, "utf8").trim() : undefined);
  if (text === undefined && !values.skill) throw new Error(`no prompt: pass --prompt, --prompt-file or --skill (or add ${file})`);
  // A skill starts the run when its name is the prompt's first word.
  return [values.skill ? `/${values.skill}` : "", text ?? ""].filter(Boolean).join(" ");
}

function slug(item: string | undefined): string {
  const s = (item ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return s ? `${s}-` : "";
}

/** The PR opened from the run's branch, if any. Failure to look it up doesn't fail the run. */
async function pullRequestFor(repo: string, branch: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  try {
    const slugOfRepo = repoSlug(repo);
    const [owner] = slugOfRepo.split("/");
    const prs = await github(env).get<{ html_url: string }[]>(`/repos/${slugOfRepo}/pulls`, { head: `${owner}:${branch}`, state: "all" });
    return prs[0]?.html_url ?? null;
  } catch (error) {
    log(`couldn't look up the run's PR: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[runner] ${error instanceof Error ? error.message : error}`);
      process.exit(2);
    },
  );
}
