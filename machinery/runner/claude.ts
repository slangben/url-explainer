/**
 * Running `claude -p` with stream-json output, and reading usage from its
 * `rate_limit_event`s: `rate_limit_info.unifiedWindows.{five_hour,seven_day}.utilization`
 * on a 0–1 scale (undocumented, observed; see the research/claude-usage-gating
 * branch), and `status: "rejected"` when a limit is hit.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

export interface Usage {
  fiveHour?: number;
  sevenDay?: number;
  rejected: boolean;
}

export type StreamEvent = { type?: string; [key: string]: unknown };

export interface ResultEvent {
  type: "result";
  subtype?: string;
  is_error?: boolean;
  result?: string;
}

/** The usage a stream event reports, or null if it isn't a rate_limit_event. */
export function usageOf(event: StreamEvent): Usage | null {
  if (event.type !== "rate_limit_event") return null;
  const info = (event.rate_limit_info ?? {}) as {
    status?: string;
    unifiedWindows?: { five_hour?: { utilization?: number }; seven_day?: { utilization?: number } };
  };
  return {
    fiveHour: info.unifiedWindows?.five_hour?.utilization,
    sevenDay: info.unifiedWindows?.seven_day?.utilization,
    rejected: info.status === "rejected",
  };
}

export function isOver(usage: Usage, limit: number): boolean {
  return usage.rejected || (usage.fiveHour ?? 0) >= limit || (usage.sevenDay ?? 0) >= limit;
}

/** The higher of two peaks, window by window. */
export function peak(a: Usage | null, b: Usage | null): Usage | null {
  if (!a || !b) return a ?? b;
  const max = (x?: number, y?: number) => (x === undefined ? y : y === undefined ? x : Math.max(x, y));
  return { fiveHour: max(a.fiveHour, b.fiveHour), sevenDay: max(a.sevenDay, b.sevenDay), rejected: a.rejected || b.rejected };
}

export interface ClaudeRun {
  /** Resolves when claude has exited. */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; result: ResultEvent | null }>;
  kill(signal: NodeJS.Signals): void;
}

/**
 * Start `claude` with these arguments. Each stream-json line is appended to
 * `transcript` (when given) and passed to `onEvent`.
 */
export function startClaude(
  args: string[],
  { cwd, env, transcript, onEvent }: { cwd: string; env: NodeJS.ProcessEnv; transcript?: string; onEvent?: (event: StreamEvent) => void },
): ClaudeRun {
  const child = spawn("claude", args, { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  let result: ResultEvent | null = null;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (transcript) appendFileSync(transcript, line + "\n");
    let event: StreamEvent;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (event.type === "result") result = event as unknown as ResultEvent;
    onEvent?.(event);
  });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; result: ResultEvent | null }>((resolve, reject) => {
    child.once("error", reject);
    // Wait for stdout to drain too, so the result event is never missed.
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let closed = false;
    const finish = () => exit && closed && resolve({ ...exit, result });
    child.once("exit", (code, signal) => {
      exit = { code, signal };
      finish();
    });
    lines.once("close", () => {
      closed = true;
      finish();
    });
  });
  return { done, kill: (signal) => child.exitCode === null && child.signalCode === null && child.kill(signal) };
}

/** The environment for claude: the runner's, without an API key (runs must use the subscription). */
export function claudeEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const result = { ...env, ...extra };
  delete result.ANTHROPIC_API_KEY;
  delete result.ANTHROPIC_AUTH_TOKEN;
  return result;
}
