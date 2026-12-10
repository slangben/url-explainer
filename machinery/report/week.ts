/**
 * The week a Weekly report covers: the ISO week (Monday to Sunday, server
 * time) before the one the report runs in. A report run on Monday 07:00
 * covers the seven days that just ended.
 */
const DAY = 86_400_000;

export interface ReportWeek {
  /** Monday 00:00, server time. */
  start: Date;
  /** The next Monday 00:00 (exclusive). */
  end: Date;
  /** `<ISO year>-W<week>`, e.g. 2026-W49. */
  label: string;
}

export function reportWeek(now: Date): ReportWeek {
  const thisMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return weekStarting(new Date(thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - 7));
}

/** The week `n` weeks before this one. */
export function weeksBefore(week: ReportWeek, n: number): ReportWeek {
  return weekStarting(new Date(week.start.getFullYear(), week.start.getMonth(), week.start.getDate() - 7 * n));
}

/** This week and the `count - 1` before it, oldest first. */
export function lastWeeks(week: ReportWeek, count: number): ReportWeek[] {
  return Array.from({ length: count }, (_, n) => weeksBefore(week, count - 1 - n));
}

function weekStarting(start: Date): ReportWeek {
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return { start, end, label: isoWeek(start) };
}

function isoWeek(monday: Date): string {
  const thursday = new Date(Date.UTC(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3));
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = 1 + Math.floor((thursday.getTime() - yearStart) / (7 * DAY));
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** A date as YYYY-MM-DD in server time. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The last day of the week, YYYY-MM-DD. */
export const lastDay = (week: ReportWeek) => localDay(new Date(week.end.getFullYear(), week.end.getMonth(), week.end.getDate() - 1));

export const contains = (week: ReportWeek, iso: string | null | undefined) => !!iso && Date.parse(iso) >= week.start.getTime() && Date.parse(iso) < week.end.getTime();
