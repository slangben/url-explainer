/**
 * The weekly Improve run (Sunday around 03:00): a plain script that starts
 * one Claude run per item, each with its own timeout and turn limit:
 *
 *   node machinery/improve.ts
 *
 * 1. The SEO pass: gathered here, kept as seo/<date>.md in the state
 *    directory, and handed to the runs that choose their own work.
 * 2. Up to 5 items, one PR each, in order:
 *    1. Requests (open owner issues no open PR handles yet);
 *    2. Ideas whose veto window has passed, best score first;
 *    3–5. open items: the run picks dependency updates, then coverage,
 *       refactors and technical SEO, then Design changes and new Ideas,
 *       within the week's caps (3 new Ideas, 1 Design change).
 *    A run that finds nothing to do says NOTHING TO DO; it doesn't use up
 *    an item, and an open item that finds nothing ends the run.
 * Each run starts with the `improve` skill, which points to the rules in
 * docs/autonomy/improve.md.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { github } from "./services/github.ts";
import { repoSlug } from "./hooks/hook.ts";
import { stateDir as defaultStateDir } from "./hooks/merge-guard.ts";
import { seoPass, type SeoConfig } from "./improve/seo.ts";
import { buildQueue, weeklyCounts, type QueueItem } from "./improve/queue.ts";

const MACHINERY_ROOT = resolve(import.meta.dirname, "..");
export const NOTHING_TO_DO = "NOTHING TO DO";

export interface ImproveConfig {
  maxItems: number;
  /** Runs in all, counting those that found nothing to do. */
  maxRuns: number;
  ideasPerWeek: number;
  designChangesPerWeek: number;
  vetoWindowDays: number;
  seo: SeoConfig;
}

const log = (message: string) => console.log(`[improve] ${message}`);

function config<T>(env: NodeJS.ProcessEnv, variable: string, file: string): T {
  return JSON.parse(readFileSync(env[variable] || join(MACHINERY_ROOT, "autonomy", file), "utf8")) as T;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

async function main(): Promise<number> {
  const env = process.env;
  const improve = config<ImproveConfig>(env, "AUTONOMY_IMPROVE_CONFIG", "improve.json");
  const { requestsSince } = config<{ requestsSince: string }>(env, "AUTONOMY_POLLER_CONFIG", "poller.json");
  const { smokeLinks } = config<{ smokeLinks: { data: string }[] }>(env, "AUTONOMY_DEPLOY_CONFIG", "deploy-watcher.json");
  const state = defaultStateDir(env);
  const repo = env.AUTONOMY_REPO || dirname(git(MACHINERY_ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const slug = repoSlug(repo);
  const now = new Date();

  // 1. The SEO pass, on the home page and a Share link.
  log("SEO pass");
  const seo = await seoPass(env, { ...improve.seo, pages: [...improve.seo.pages, ...smokeLinks.slice(0, 1).map((l) => `/s/${l.data}`)] }, now);
  mkdirSync(join(state, "seo"), { recursive: true });
  const seoFile = join(state, "seo", `${now.toISOString().slice(0, 10)}.md`);
  writeFileSync(seoFile, seo);

  // 2. The queue.
  const api = github(env);
  const queue = await buildQueue(api, slug, { now, requestsSince, vetoWindowDays: improve.vetoWindowDays });
  for (const line of queue.skipped) log(`skipped ${line}`);
  const concrete: QueueItem[] = [...queue.requests, ...queue.ideas];
  let counts = { ideasThisWeek: queue.ideasThisWeek, designChangesThisWeek: queue.designChangesThisWeek };

  const done: string[] = [];
  let items = 0;
  for (let runs = 0; runs < improve.maxRuns && items < improve.maxItems; runs++) {
    const next = concrete.shift();
    const runItem = next ? `${next.kind}-${next.issue}` : `open-${items + 1}`;
    const prompt = next
      ? itemPrompt(next, improve, done)
      : openPrompt({
          seo,
          done,
          ideasLeft: Math.max(0, improve.ideasPerWeek - counts.ideasThisWeek),
          designChangesLeft: Math.max(0, improve.designChangesPerWeek - counts.designChangesThisWeek),
          itemsLeft: improve.maxItems - items,
        });
    log(`item ${items + 1} of ${improve.maxItems}: ${runItem}`);
    const run = startRun(state, env, runItem, prompt);
    if (["skipped-usage", "usage-stop", "interrupted"].includes(run.outcome)) {
      log(`the run was ${run.outcome}; stopping the Improve run`);
      break;
    }
    // The runner failing before Claude started (setup, worktree, lock) would
    // fail every item the same way.
    if (run.note.startsWith("runner error:") || run.note === NO_LOG_LINE) {
      log(`the runner itself failed (${firstLine(run.note)}); stopping the Improve run`);
      return 1;
    }
    if (run.note.includes(NOTHING_TO_DO)) {
      log(`${runItem}: nothing to do`);
      if (!next) break;
      continue;
    }
    items++;
    done.push(`${runItem}: ${run.outcome}${run.pr ? ` (${run.pr})` : ""} ${firstLine(run.note)}`);
    // What the run opened counts against the week's caps.
    if (!next) counts = await weeklyCounts(api, slug, new Date());
  }
  log(`done: ${items} item(s)`);
  return 0;
}

const NO_LOG_LINE = "the runner wrote no log line";

function firstLine(text: string): string {
  return text.split("\n").find((l) => l.trim())?.slice(0, 200) ?? "";
}

/** Runs one item through the runner; its own log line's outcome, PR and note. */
function startRun(state: string, env: NodeJS.ProcessEnv, item: string, prompt: string) {
  const file = join(state, "runs.jsonl");
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
  const before = lines().length;
  spawnSync(process.execPath, [join(import.meta.dirname, "runner.ts"), "--loop", "improve", "--item", item, "--skill", "improve", "--prompt", prompt], {
    stdio: "inherit",
    env,
  });
  const written = lines()
    .slice(before)
    .map((l) => JSON.parse(l) as { item: string; outcome: string; pr: string | null; note: string })
    .filter((l) => l.item === item)
    .at(-1);
  return written ?? { outcome: "failed", pr: null, note: NO_LOG_LINE };
}

function doneSoFar(done: string[]): string {
  return done.length ? `\n\nDone earlier in this Improve run:\n${done.map((d) => `- ${d}`).join("\n")}` : "";
}

function itemPrompt(item: QueueItem, config: ImproveConfig, done: string[]): string {
  if (item.kind === "request") {
    return (
      `Item: the owner's Request, issue #${item.issue} (${item.title}). Read the whole issue. Do it in one PR through the Gates, or turn it into an Ask if it crosses an Ask line, and say so on the issue. ` +
      `If it is waiting on the owner or already handled, change nothing and end with ${NOTHING_TO_DO}.${doneSoFar(done)}`
    );
  }
  return (
    `Item: Idea #${item.issue} (${item.title}). Its veto window (${config.vetoWindowDays} days) has passed without a veto. Re-read it and its comments, then build it in one PR through the Gates, ` +
    `and mark it acted on as the rules say. If it no longer makes sense, say why on the issue and end with ${NOTHING_TO_DO}.${doneSoFar(done)}`
  );
}

function openPrompt({ seo, done, ideasLeft, designChangesLeft, itemsLeft }: { seo: string; done: string[]; ideasLeft: number; designChangesLeft: number; itemsLeft: number }): string {
  return (
    `Item: choose the most valuable work yourself, in the rules' order: dependency updates, then coverage, refactors and technical SEO, then a Design change or new Ideas. One PR (or, for Ideas, the Idea issues) for this item; ${itemsLeft} item(s) are left in this run. ` +
    `This week you may still open ${ideasLeft} new Idea issue(s) and ${designChangesLeft} Design change(s). If there is nothing worth doing, end with ${NOTHING_TO_DO}.${doneSoFar(done)}\n\n` +
    `This week's SEO pass:\n\n${seo}`
  );
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[improve] ${error instanceof Error ? error.message : error}`);
      process.exit(2);
    },
  );
}
