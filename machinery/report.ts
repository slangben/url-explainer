/**
 * The Weekly report (Mondays around 07:00): a plain script that gathers the
 * week before from GoatCounter, Search Console, Sentry, Netlify, the run log
 * and GitHub, has one short Claude run write the three-line Summary, and
 * publishes it as the pinned `Weekly report <ISO year>-W<week>` issue,
 * closing and unpinning last week's:
 *
 *   node machinery/report.ts
 *
 * A section that can't be gathered says why. It also opens a renewal Ask 30
 * days before the setup-token or the Netlify token expires
 * (autonomy/report.json holds the dates).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { github } from "./services/github.ts";
import { goatcounter } from "./services/goatcounter.ts";
import { netlify } from "./services/netlify.ts";
import { searchConsole } from "./services/search-console.ts";
import { sentry } from "./services/sentry.ts";
import { required } from "./services/http.ts";
import { repoSlug } from "./hooks/hook.ts";
import { stateDir as defaultStateDir } from "./hooks/merge-guard.ts";
import { findVetoes } from "./github/vetoes.ts";
import { lastDay, lastWeeks, localDay, reportWeek } from "./report/week.ts";
import { northStar, pageVisitors, searchesByWeek, usage, weekHits } from "./report/traffic.ts";
import { closedPulls, ideasActedOn, instructionChanges, listIssues, newIdeas, openWithAge, pullFiles, shipped, type PullFile } from "./report/github.ts";
import { deploys, gateStatus, rollbacks, sentryErrors } from "./report/health.ts";
import { trends, usagePeaks } from "./report/trends.ts";
import { registryChanges } from "./report/registry.ts";
import { credentialStatus, publishReport } from "./report/publish.ts";

const MACHINERY_ROOT = resolve(import.meta.dirname, "..");
/** GitHub caps an issue body at 65,536 characters. */
const BODY_CHARS = 60_000;
/** The prompt goes to claude as one argument, which Linux caps at 128 KiB. */
const PROMPT_BYTES = 90_000;

export interface ReportConfig {
  /** When each credential expires, YYYY-MM-DD, or null if unknown. */
  tokenExpiry: Record<string, string | null>;
  renewalAskDays: number;
}

const log = (message: string) => console.log(`[report] ${message}`);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function config<T>(env: NodeJS.ProcessEnv, variable: string, file: string): T {
  return JSON.parse(readFileSync(env[variable] || join(MACHINERY_ROOT, "autonomy", file), "utf8")) as T;
}

/** Runs `gather`; if it throws, says why instead. */
async function attempt(gather: () => Promise<string> | string): Promise<string> {
  try {
    return await gather();
  } catch (error) {
    return `_Unavailable: ${message(error)}_`;
  }
}

/** The result of `gather`, or the error it threw (synchronously or not). */
async function attemptOrError<T>(gather: () => Promise<T>): Promise<T | Error> {
  try {
    return await gather();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function main(): Promise<number> {
  const env = process.env;
  const now = new Date();
  const state = defaultStateDir(env);
  const repo = env.AUTONOMY_REPO || dirname(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: MACHINERY_ROOT, encoding: "utf8" }).trim());
  const slug = repoSlug(repo);
  const settings = config<ReportConfig>(env, "AUTONOMY_REPORT_CONFIG", "report.json");
  const improve = config<{ vetoWindowDays: number; seo: { searchConsoleSite: string } }>(env, "AUTONOMY_IMPROVE_CONFIG", "improve.json");
  const week = reportWeek(now);
  const fiveWeeks = lastWeeks(week, 5);
  const fourWeeks = lastWeeks(week, 4);
  log(`Weekly report ${week.label}`);
  try {
    execFileSync("git", ["fetch", "-q", "origin", "main"], { cwd: repo, stdio: "ignore" });
  } catch {
    log("couldn't fetch origin/main; using the last fetched");
  }

  const api = github(env);
  const settle = <T>(promise: Promise<T>) => {
    promise.catch(() => {}); // Reported by the sections that use it.
    return promise;
  };
  const pulls = settle(closedPulls(api, slug, fourWeeks[0].start.toISOString()));
  const merged = settle(pulls.then((all) => all.filter((p) => p.merged_at && p.merged_at >= week.start.toISOString() && p.merged_at < week.end.toISOString())));
  const files = settle(
    merged.then(async (all) => {
      const map = new Map<number, PullFile[]>();
      for (const pull of all) map.set(pull.number, await pullFiles(api, slug, pull.number));
      return map;
    }),
  );
  const ideas = settle(listIssues(api, slug, "autonomy:idea", "all"));
  const asks = settle(listIssues(api, slug, "autonomy:ask", "open"));
  const stuck = settle(listIssues(api, slug, "autonomy:stuck", "all"));
  // One week at a time: GoatCounter's API is rate-limited.
  const hits = settle(
    (async () => {
      const all = [];
      for (const w of fiveWeeks) all.push(await weekHits(goatcounter(env), w));
      return all;
    })(),
  );

  const sections: [string, string][] = [];
  const add = async (heading: string, gather: () => Promise<string> | string) => sections.push([heading, await attempt(gather)]);

  await add("North Star", async () => {
    const visitors = await attemptOrError(async () => (await hits).map(pageVisitors));
    const searches = await attemptOrError(() => searchesByWeek(searchConsole(env), improve.seo.searchConsoleSite, fiveWeeks));
    return northStar(fiveWeeks, visitors, searches);
  });
  sections.push(["Summary", "_Summary pending._"]);
  await add("Shipped", async () => shipped(slug, await merged, await files));
  await add("Production health", async () =>
    [
      "**Deploys**",
      "",
      await attempt(() => deploys(netlify(env), required(env, "NETLIFY_SITE_ID"), week)),
      "",
      "**Rollbacks**",
      "",
      await attempt(() => rollbacks(state, week)),
      "",
      "**Sentry**",
      "",
      await attempt(() => sentryErrors(sentry(env), env.SENTRY_ORG || "stefanl", env.SENTRY_PROJECT || "javascript-nextjs", week)),
      "",
      "**Gates**",
      "",
      await attempt(() => gateStatus(repo)),
      "",
      "**Credentials**",
      "",
      await attempt(async () => credentialStatus(api, slug, settings.tokenExpiry, settings.renewalAskDays, await asks, now)),
    ].join("\n"),
  );
  await add("Usage", async () => {
    const all = await hits;
    return usage(all.at(-1)!, all.at(-2)!);
  });
  await add("Learned", async () =>
    [
      "**Instruction changes**",
      "",
      await attempt(async () => instructionChanges(await merged, await files)),
      "",
      "**Four-week trends**",
      "",
      await attempt(async () => {
        const vetoes = await findVetoes(api, slug, await ideas, await pulls, fourWeeks[0].start.toISOString(), week.end.toISOString());
        return trends(state, fourWeeks, await stuck, vetoes);
      }),
    ].join("\n"),
  );
  await add("New Ideas", async () => newIdeas(api, slug, await ideas, week, improve.vetoWindowDays));
  await add("Ideas acted on", async () => ideasActedOn(api, slug, await ideas, week, now));
  await add("Open Asks", async () => openWithAge(await asks, now, "No open Asks."));
  await add("Stuck signals", async () => openWithAge(await stuck, now, "No stuck signals."));
  await add("Event registry changes", () => registryChanges(repo, week.start));
  await add("Claude usage peaks", () => usagePeaks(state, week));

  const render = () =>
    clipChars(
      [`🤖 Weekly report for ${week.label}: Monday ${localDay(week.start)} to Sunday ${lastDay(week)}.`, ...sections.map(([heading, body]) => `## ${heading}\n\n${body}`)].join("\n\n"),
      BODY_CHARS,
    );

  const summary = summarise(state, env, week.label, render());
  sections[1][1] = summary;
  const title = `Weekly report ${week.label}`;
  const { issue, problems } = await publishReport(api, slug, title, render());
  for (const problem of problems) log(problem);
  log(`published #${issue.number}`);
  return 0;
}

/** The three-line Summary, from one short Claude run through the runner. */
function summarise(state: string, env: NodeJS.ProcessEnv, item: string, draft: string): string {
  const prompt = clipBytes(
    "Write the Summary for the Weekly report below: exactly three lines, each one plain sentence of at most 120 characters, for the owner, who may read nothing else. " +
      "Say what matters most this week: growth, what shipped, problems, and anything waiting on the owner. Use only the report; don't use tools and don't change anything. " +
      "Reply with the three lines and nothing else.\n\n" +
      draft,
    PROMPT_BYTES,
  );
  const file = join(state, "runs.jsonl");
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
  const before = lines().length;
  spawnSync(process.execPath, [join(import.meta.dirname, "runner.ts"), "--loop", "report", "--item", item, "--prompt", prompt], { stdio: "inherit", env });
  const run = lines()
    .slice(before)
    .map((l) => JSON.parse(l) as { item: string; outcome: string; note: string })
    .filter((l) => l.item === item)
    .at(-1);
  const text = run?.outcome === "completed" ? run.note.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3).join("\n") : "";
  return text || `_No summary this week: the summary run ${run ? run.outcome : "wrote no log line"}._`;
}

function clipChars(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n\n… cut short: the report was longer than GitHub allows.`;
}

function clipBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  return Buffer.from(text).subarray(0, max).toString("utf8").replace(/�$/, "");
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[report] ${message(error)}`);
      process.exit(2);
    },
  );
}
