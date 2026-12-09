/**
 * A scriptable stand-in for the `claude` binary. `scriptClaude` writes a script
 * and returns the environment that puts the stub first on PATH. Each call of
 * the stub plays the next run of the script (the last run repeats) and records
 * how it was called.
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Step =
  /** Write one stream-json event (a line of JSON) to stdout. */
  | { emit: Record<string, unknown> }
  /** Write text to stderr. */
  | { stderr: string }
  /** Wait. SIGTERM during a wait exits with 143, like `claude -p`. */
  | { sleep: number }
  /** Exit now with this code. A run that ends without one exits 0. */
  | { exit: number }
  /**
   * Run a shell command in the stub's working directory and emit its output
   * as a `{ type: "stub_capture", command, output }` event, so a test can see
   * the state the stub ran in (or change it, as an agent would).
   */
  | { capture: string };

export type Run = Step[];

export interface Invocation {
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export const STUB_CLAUDE_BIN = dirname(fileURLToPath(import.meta.url));

const SCRIPT = "script.json";
const INVOCATIONS = "invocations.jsonl";

export function scriptClaude(runs: Run[]) {
  const dir = mkdtempSync(join(tmpdir(), "stub-claude-"));
  writeFileSync(join(dir, SCRIPT), JSON.stringify(runs));
  return {
    env: { PATH: `${STUB_CLAUDE_BIN}:${process.env.PATH}`, STUB_CLAUDE_DIR: dir },
    invocations(): Invocation[] {
      return readInvocations(dir);
    },
  };
}

function readInvocations(dir: string): Invocation[] {
  const file = join(dir, INVOCATIONS);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Invocation);
}

/** Record this call and pick its run. Used by stub.ts. */
export function nextRun(dir: string, invocation: Invocation): Run {
  const runs = JSON.parse(readFileSync(join(dir, SCRIPT), "utf8")) as Run[];
  const index = readInvocations(dir).length;
  appendFileSync(join(dir, INVOCATIONS), JSON.stringify(invocation) + "\n");
  return runs[Math.min(index, runs.length - 1)] ?? [];
}

// Builders for the stream-json events `claude -p --output-format stream-json`
// emits. Shapes follow docs/research on the research/claude-usage-gating branch.

const SESSION_ID = "00000000-0000-4000-8000-000000000000";

export function systemInit(model = "claude-haiku-5-5") {
  return { type: "system", subtype: "init", session_id: SESSION_ID, model, tools: [], permissionMode: "dontAsk" };
}

export function assistantText(text: string) {
  return {
    type: "assistant",
    session_id: SESSION_ID,
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

/**
 * A `rate_limit_event`. `fiveHour` and `sevenDay` are utilisation on a 0–1
 * scale, in the undocumented `unifiedWindows` object; omit both to leave it
 * out, as a setup-token run might.
 */
export function rateLimitEvent({
  fiveHour,
  sevenDay,
  status = "allowed",
}: { fiveHour?: number; sevenDay?: number; status?: "allowed" | "allowed_warning" | "rejected" } = {}) {
  const resetsAt = 1_796_498_400;
  const window = (utilization: number) => ({ utilization, resetsAt, status });
  return {
    type: "rate_limit_event",
    session_id: SESSION_ID,
    rate_limit_info: {
      status,
      resetsAt,
      rateLimitType: "five_hour",
      isUsingOverage: false,
      ...(fiveHour === undefined && sevenDay === undefined
        ? {}
        : {
            unifiedWindows: {
              ...(fiveHour === undefined ? {} : { five_hour: window(fiveHour) }),
              ...(sevenDay === undefined ? {} : { seven_day: window(sevenDay) }),
            },
          }),
    },
  };
}

export function result({ isError = false, text = "Done.", numTurns = 1 } = {}) {
  return {
    type: "result",
    subtype: "success",
    is_error: isError,
    result: text,
    num_turns: numTurns,
    total_cost_usd: 0,
    session_id: SESSION_ID,
  };
}
