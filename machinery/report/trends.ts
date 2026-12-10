/**
 * The Learned section's four-week trends (Fix run success, rollbacks, stuck
 * signals, vetoes, first-attempt Gate failures) and the week's Claude usage
 * peaks, from the run log, the signals, the run transcripts and GitHub.
 */
import type { Issue } from "../github/issues.ts";
import type { Veto } from "../github/vetoes.ts";
import { firstGateRun, readRunLog, transcriptsBetween } from "../runner/history.ts";
import { readSignals } from "../signals.ts";
import { contains, type ReportWeek } from "./week.ts";

export function trends(state: string, weeks: ReportWeek[], stuck: Issue[], vetoes: Veto[]): string {
  const runs = readRunLog(state);
  const signals = readSignals(state);
  const gateFailures = transcriptsBetween(state, weeks[0].start.toISOString(), weeks.at(-1)!.end.toISOString())
    .filter((t) => firstGateRun(t.file)?.failed)
    .map((t) => t.started);
  const perWeek = (count: (week: ReportWeek) => string | number) => weeks.map((w) => ` ${count(w)} |`).join("");
  const fixRuns = (w: ReportWeek) => runs.filter((r) => r.loop === "fix" && contains(w, r.start));
  return [
    `| | ${weeks.map((w) => w.label).join(" | ")} |`,
    `|---|${weeks.map(() => "---|").join("")}`,
    `| Fix runs succeeded |${perWeek((w) => `${fixRuns(w).filter((r) => r.outcome === "completed").length} of ${fixRuns(w).length}`)}`,
    `| Rollbacks |${perWeek((w) => signals.filter((s) => s.kind === "production-broken" && contains(w, s.createdAt)).length)}`,
    `| Stuck signals |${perWeek((w) => stuck.filter((i) => contains(w, i.created_at)).length)}`,
    `| Vetoes |${perWeek((w) => vetoes.filter((v) => contains(w, v.at)).length)}`,
    `| First-attempt Gate failures |${perWeek((w) => gateFailures.filter((t) => contains(w, t)).length)}`,
  ].join("\n");
}

export function usagePeaks(state: string, week: ReportWeek): string {
  const runs = readRunLog(state).filter((r) => contains(week, r.start) && r.peakUsage);
  const peak = (key: "fiveHour" | "sevenDay") => runs.filter((r) => typeof r.peakUsage![key] === "number").sort((a, b) => b.peakUsage![key]! - a.peakUsage![key]!)[0];
  const line = (label: string, key: "fiveHour" | "sevenDay") => {
    const run = peak(key);
    return run ? `- Peak ${label} usage: **${Math.round(run.peakUsage![key]! * 100)}%**, in ${run.loop} ${run.item} (${run.start.slice(0, 16).replace("T", " ")} UTC)` : `- Peak ${label} usage: not recorded.`;
  };
  return runs.length ? [line("5-hour", "fiveHour"), line("weekly", "sevenDay")].join("\n") : "No usage recorded this week.";
}
