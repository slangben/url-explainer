/**
 * Failure signals raised by the plain scripts (the deploy watcher now, the
 * signal poller later), as JSON Lines in the state directory's signals.jsonl.
 * The poller ranks them by priority (spec #20, story 61):
 *   1 production broken · 2 a new Sentry error in the current release ·
 *   3 `main` failing its Gates, or a failed Netlify build ·
 *   4 a high or critical advisory · 5 other Sentry errors · 6 low or moderate advisories
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface FailureSignal {
  /** Stable for the same failure, so repeats can be recognised. */
  id: string;
  priority: 1 | 2 | 3 | 4 | 5 | 6;
  kind: string;
  summary: string;
  /** Evidence: logs, failed checks, links. */
  details: string;
  sha?: string;
  createdAt: string;
}

export function raiseSignal(stateDir: string, signal: Omit<FailureSignal, "createdAt">): FailureSignal {
  mkdirSync(stateDir, { recursive: true });
  const full = { ...signal, createdAt: new Date().toISOString() };
  appendFileSync(join(stateDir, "signals.jsonl"), JSON.stringify(full) + "\n");
  return full;
}

export function readSignals(stateDir: string): FailureSignal[] {
  const file = join(stateDir, "signals.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as FailureSignal);
}
