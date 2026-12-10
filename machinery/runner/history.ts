/**
 * What the runner leaves behind in the state directory, read back: the run
 * log (runs.jsonl) and each run's stream-json transcript (runs/<run id>.jsonl),
 * with the first Gate run each transcript records. Shared by the Retro run and
 * the Weekly report.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface RunLine {
  loop: string;
  item: string;
  outcome: string;
  pr: string | null;
  start: string;
  durationSeconds: number;
  peakUsage: { fiveHour?: number | null; sevenDay?: number | null } | null;
  note: string;
}

export function readRunLog(state: string): RunLine[] {
  const file = join(state, "runs.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RunLine);
}

export interface Transcript {
  file: string;
  runId: string;
  /** When the run started, from the timestamp in its id. */
  started: string;
}

/** Transcripts of runs started in [since, until), oldest first. */
export function transcriptsBetween(state: string, since: string, until = "9999"): Transcript[] {
  const folder = join(state, "runs");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => ({ file: join(folder, name), runId: name.replace(/\.jsonl$/, ""), started: runStart(name) }))
    .filter((t): t is Transcript => !!t.started && t.started >= since && t.started < until)
    .sort((a, b) => a.started.localeCompare(b.started));
}

function runStart(name: string): string | null {
  const stamp = /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/.exec(name);
  return stamp ? `${stamp[1]}-${stamp[2]}-${stamp[3]}T${stamp[4]}:${stamp[5]}:${stamp[6]}.000Z` : null;
}

const GATE_RUN = /(^|[;&|(]\s*)(bash\s+)?(\.\/)?scripts\/gates\.sh\b|(^|[;&|(]\s*)yarn\s+gates\b/;

export interface GateRun {
  command: string;
  failed: boolean;
  output: string;
  /** The last Gate the output reached, if any. */
  gate: string | null;
}

/** The first Gate run in a transcript whose result is known (not sent to the background). */
export function firstGateRun(file: string): GateRun | null {
  const calls = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let event: { type?: string; message?: { content?: unknown } };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const content = Array.isArray(event.message?.content) ? (event.message.content as Record<string, unknown>[]) : [];
    for (const block of content) {
      if (event.type === "assistant" && block.type === "tool_use" && block.name === "Bash") {
        const input = block.input as { command?: string; run_in_background?: boolean };
        if (GATE_RUN.test(input.command ?? "") && !input.run_in_background) calls.set(String(block.id), input.command!);
      }
      if (event.type === "user" && block.type === "tool_result" && calls.has(String(block.tool_use_id))) {
        const output = textOf(block.content);
        const gates = [...output.matchAll(/== Gate: ([\w-]+) ==/g)];
        return { command: calls.get(String(block.tool_use_id))!, failed: block.is_error === true, output, gate: gates.at(-1)?.[1] ?? null };
      }
    }
  }
  return null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part: { text?: string }) => part.text ?? "").join("\n");
  return "";
}
