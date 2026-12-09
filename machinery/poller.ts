/**
 * The signal poller: a plain script (no Claude) that a timer starts every 12
 * hours. It spends Claude usage only when there is work:
 *
 *   node machinery/poller.ts
 *
 * 1. Makes sure the `autonomy:*` labels exist.
 * 2. Collects what needs a run, ranked:
 *    1 production broken (the deploy watcher rolled back and is still locked)
 *    2 a new Sentry error first seen in the current release
 *    3 `main` failing its Gates, or a failed Netlify build (from the deploy watcher)
 *    4 a high or critical security advisory (Dependabot)
 *    4.5 owner follow-ups: an open Ask or Idea with an unanswered owner comment,
 *        or an owner issue (a Request) without an answer
 *    5 other Sentry errors
 *    6 low or moderate advisories
 * 3. Starts one Fix run per item, in that order: at most 2 per poll and 4 a
 *    day ("production broken" goes regardless). Follow-up runs count too.
 * 4. Parks an item still failing after 3 Fix runs, with an `autonomy:stuck`
 *    issue; it comes back after a week, or sooner when related code changes.
 *
 * An item is still failing when it is seen again after its last run: a
 * persistent failure (Gates, a locked site, an open advisory) is seen at
 * every poll, a Sentry issue when it has new events, a follow-up when the
 * owner has the last word again. An item that is no longer collected is
 * cleared and forgotten, and its stuck issue closed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { github } from "./services/github.ts";
import { sentry } from "./services/sentry.ts";
import type { JsonApi } from "./services/http.ts";
import { repoSlug } from "./hooks/hook.ts";
import { VERIFIED_FILE, stateDir as defaultStateDir } from "./hooks/merge-guard.ts";
import { agentBody, isAgentWritten } from "./github/marker.ts";
import { acquireRunLock } from "./runner/lock.ts";
import { readSignals } from "./signals.ts";
import { readDeployState } from "./deploy/state.ts";

const MACHINERY_ROOT = resolve(import.meta.dirname, "..");
const DAY = 24 * 60 * 60 * 1000;

export interface PollerConfig {
  fixRunsPerPoll: number;
  fixRunsPerDay: number;
  maxAttempts: number;
  parkDays: number;
  /** Owner issues opened before this aren't Requests (the Bootstrap phase's tickets). */
  requestsSince: string;
  sentryPeriod: string;
  gates: { setup: string[]; command: string[]; timeoutMinutes: number };
  lockPollSeconds: number;
}

export const LABELS: { name: string; color: string; description: string }[] = [
  { name: "autonomy:report", color: "0e8a16", description: "The Weekly report" },
  { name: "autonomy:ask", color: "d93f0b", description: "The Autonomy system asks the owner" },
  { name: "autonomy:idea", color: "1d76db", description: "An Idea, waiting a week for a veto" },
  { name: "autonomy:stuck", color: "b60205", description: "Something the Autonomy system couldn't fix" },
  { name: "autonomy:vetoed", color: "000000", description: "The owner's veto (the owner's label only)" },
];

/** Something that needs a run. */
interface Item {
  /** Stable while it's the same failure: the key for attempts and parking. */
  id: string;
  rank: number;
  kind: string;
  summary: string;
  details: string;
  /** When it was last seen failing (or the owner last spoke). */
  seenAt: string;
  /** Path prefixes whose change on `main` brings it back from parking ("" is any change). */
  paths: string[];
  followUp?: { issue: number; request: boolean };
}

interface Tracked {
  attempts: number;
  lastAttemptAt: string | null;
  parkedAt: string | null;
  parkedSha: string | null;
  stuckIssue: number | null;
}

interface PollerState {
  items: Record<string, Tracked>;
}

/** Which collector each item comes from, by id prefix: a failed collector's items aren't cleared. */
type Source = "deploy" | "sentry" | "gates" | "advisory" | "follow-up";

const log = (message: string) => console.log(`[poller] ${message}`);
const message = (error: unknown) => (error instanceof Error ? error.message.split("\n")[0] : String(error));

class Poller {
  private readonly github: JsonApi;
  private readonly slug: string;
  private readonly now = new Date();
  private readonly failedSources = new Set<Source>();
  private state: PollerState;
  private mainSha = "";

  private readonly env: NodeJS.ProcessEnv;
  private readonly config: PollerConfig;
  private readonly stateDir: string;
  private readonly repo: string;

  constructor(env: NodeJS.ProcessEnv, config: PollerConfig, stateDir: string, repo: string) {
    this.env = env;
    this.config = config;
    this.stateDir = stateDir;
    this.repo = repo;
    this.github = github(env);
    this.slug = repoSlug(repo);
    const file = join(stateDir, "poller-state.json");
    this.state = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as PollerState) : { items: {} };
  }

  async run(): Promise<number> {
    await this.ensureLabels();
    git(this.repo, "fetch", "-q", "origin", "main");
    this.mainSha = git(this.repo, "rev-parse", "origin/main");

    const items = new Map<string, Item>();
    const collect = async (source: Source, collector: () => Promise<Item[]> | Item[]) => {
      try {
        for (const item of await collector()) if (!items.has(item.id)) items.set(item.id, item);
      } catch (error) {
        this.failedSources.add(source);
        log(`couldn't collect ${source} signals: ${message(error)}`);
      }
    };
    await collect("deploy", () => this.deploySignals());
    await collect("sentry", () => this.sentrySignals());
    await collect("advisory", () => this.advisorySignals());
    await collect("follow-up", () => this.followUps());
    await collect("gates", () => this.gatesSignal());

    await this.forgetCleared(items);
    await this.reactivateParked(items);

    const pending = [...items.values()]
      .filter((item) => this.isPending(item))
      .sort((a, b) => a.rank - b.rank || a.seenAt.localeCompare(b.seenAt) || a.id.localeCompare(b.id));
    let startedThisPoll = 0;
    for (const item of pending) {
      const tracked = this.track(item.id);
      if (tracked.attempts >= this.config.maxAttempts) {
        await this.park(item, tracked);
        continue;
      }
      const urgent = item.rank === 1;
      if (!urgent && (startedThisPoll >= this.config.fixRunsPerPoll || this.runsToday() >= this.config.fixRunsPerDay)) {
        log(`cap reached; ${item.id} waits for the next poll`);
        continue;
      }
      const outcome = this.startRun(item, tracked.attempts + 1);
      if (outcome === "skipped-usage" || outcome === "interrupted") {
        log(`the run was ${outcome}; stopping this poll`);
        break;
      }
      tracked.attempts++;
      tracked.lastAttemptAt = new Date().toISOString();
      startedThisPoll++;
      this.save();
      if (outcome === "usage-stop") {
        log("usage is high; stopping this poll");
        break;
      }
    }
    this.save();
    return this.failedSources.size ? 1 : 0;
  }

  // ---- Collectors -------------------------------------------------------

  /** From the deploy watcher: production broken while it's locked, and the failures of main's newest judged commit. */
  private deploySignals(): Item[] {
    const deploy = readDeployState(this.stateDir);
    if (!deploy) return [];
    const signals = readSignals(this.stateDir);
    const latest = (kind: string, sha?: string | null) => signals.filter((s) => s.kind === kind && (sha === undefined || s.sha === sha)).at(-1);
    const items: Item[] = [];
    const broken = deploy.mode === "locked" ? latest("production-broken") : undefined;
    if (broken) {
      items.push({ id: "deploy:production-broken", rank: 1, kind: broken.kind, summary: broken.summary, details: broken.details, seenAt: this.now.toISOString(), paths: [""] });
    }
    for (const kind of ["netlify-build-failed", "netlify-no-deploy", "netlify-not-published", "fix-deploy-failed"]) {
      const signal = latest(kind, deploy.last_judged_sha);
      if (signal) items.push({ id: `deploy:${kind}`, rank: 3, kind, summary: signal.summary, details: signal.details, seenAt: this.now.toISOString(), paths: [""] });
    }
    return items;
  }

  /** Unresolved Sentry issues; those first seen in the release in production rank higher. */
  private async sentrySignals(): Promise<Item[]> {
    const api = sentry(this.env);
    const path = `/projects/${this.env.SENTRY_ORG || "stefanl"}/${this.env.SENTRY_PROJECT || "javascript-nextjs"}/issues/`;
    type Issue = { id: string; title: string; culprit?: string; permalink: string; lastSeen: string; count?: string; isUnhandled?: boolean };
    const issues = await api.get<Issue[]>(path, { query: "is:unresolved", statsPeriod: this.config.sentryPeriod });
    const release = readDeployState(this.stateDir)?.last_good_sha;
    const current = new Set(
      release ? (await api.get<Issue[]>(path, { query: `is:unresolved firstRelease:${release}`, statsPeriod: this.config.sentryPeriod })).map((i) => i.id) : [],
    );
    return issues.map((issue) => ({
      id: `sentry:${issue.id}`,
      rank: current.has(issue.id) ? 2 : 5,
      kind: current.has(issue.id) ? "sentry-current-release" : "sentry",
      summary: `Sentry: ${issue.title}`,
      details: `${issue.permalink}\nCulprit: ${issue.culprit ?? "?"}\nEvents: ${issue.count ?? "?"}, last seen ${issue.lastSeen}${issue.isUnhandled ? ", unhandled" : ""}${current.has(issue.id) ? `\nFirst seen in the release in production (${release})` : ""}`,
      seenAt: issue.lastSeen,
      paths: ["app/", "package.json", "yarn.lock", "next.config.ts"],
    }));
  }

  /** Open Dependabot alerts, one item per advisory. */
  private async advisorySignals(): Promise<Item[]> {
    type Alert = {
      html_url: string;
      security_advisory: { ghsa_id: string; summary: string; severity: string };
      security_vulnerability: { package: { name: string }; first_patched_version?: { identifier: string } | null };
    };
    const alerts = await this.github.get<Alert[]>(`/repos/${this.slug}/dependabot/alerts`, { state: "open", per_page: 100 });
    return alerts.map((alert) => {
      const { ghsa_id, summary, severity } = alert.security_advisory;
      const serious = severity === "high" || severity === "critical";
      return {
        id: `advisory:${ghsa_id}`,
        rank: serious ? 4 : 6,
        kind: `advisory-${severity}`,
        summary: `${severity} advisory in ${alert.security_vulnerability.package.name}: ${summary}`,
        details: `${alert.html_url}\nPatched in ${alert.security_vulnerability.first_patched_version?.identifier ?? "no version yet"}`,
        seenAt: this.now.toISOString(),
        paths: ["package.json", "yarn.lock"],
      };
    });
  }

  /** Open Asks and Ideas, and Requests, where the owner had the last word. */
  private async followUps(): Promise<Item[]> {
    type Issue = { number: number; title: string; body: string | null; created_at: string; labels: { name: string }[]; pull_request?: unknown };
    type Comment = { body: string; created_at: string };
    const issues = (await this.allPages<Issue>(`/repos/${this.slug}/issues`, { state: "open" })).filter((i) => !i.pull_request);
    const items: Item[] = [];
    for (const issue of issues) {
      const labels = issue.labels.map((l) => l.name);
      const discussed = labels.includes("autonomy:ask") || labels.includes("autonomy:idea");
      const request = !labels.some((l) => l.startsWith("autonomy:")) && !isAgentWritten(issue.body) && issue.created_at >= this.config.requestsSince;
      if (!discussed && !request) continue;

      const comments = await this.allPages<Comment>(`/repos/${this.slug}/issues/${issue.number}/comments`);
      const owner = comments.filter((c) => !isAgentWritten(c.body));
      const agent = comments.filter((c) => isAgentWritten(c.body));
      const lastOwner = owner.at(-1)?.created_at ?? (request ? issue.created_at : undefined);
      const lastAgent = agent.at(-1)?.created_at ?? "";
      if (!lastOwner || lastOwner <= lastAgent) continue;

      const kind = request ? "request" : labels.includes("autonomy:ask") ? "ask-comment" : "idea-comment";
      const latest = owner.at(-1)?.body ?? issue.body ?? "";
      items.push({
        id: `follow-up:${issue.number}`,
        rank: 4.5,
        kind,
        summary: `#${issue.number} ${issue.title}`,
        details: `The owner's latest words:\n\n${latest}`,
        seenAt: lastOwner,
        paths: [],
        followUp: { issue: issue.number, request },
      });
    }
    return items;
  }

  /** Every page of a GitHub list (issues and comments come oldest first, so the newest are on the last page). */
  private async allPages<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const batch = await this.github.get<T[]>(path, { ...query, per_page: 100, page });
      all.push(...batch);
      if (batch.length < 100) return all;
    }
  }

  /** The Gates on main's head, unless the Gate runner already passed it. */
  private async gatesSignal(): Promise<Item[]> {
    const gitDir = git(this.repo, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const verified = join(gitDir, VERIFIED_FILE);
    if (existsSync(verified) && readFileSync(verified, "utf8").split("\n").includes(this.mainSha)) return [];

    const lock = await acquireRunLock(this.stateDir, "poll", { pollMs: this.config.lockPollSeconds * 1000 });
    const worktree = join(this.stateDir, "worktrees", `gates-${this.mainSha.slice(0, 12)}-${Date.now()}`);
    try {
      log(`running the Gates on main (${this.mainSha.slice(0, 7)})`);
      mkdirSync(dirname(worktree), { recursive: true });
      git(this.repo, "worktree", "add", "-q", "--detach", worktree, this.mainSha);
      const steps = [this.config.gates.setup, this.config.gates.command].filter((step) => step.length);
      for (const step of steps) {
        const run = spawnSync("sh", ["-c", '"$@" 2>&1', "sh", ...step], {
          cwd: worktree,
          env: this.env,
          encoding: "utf8",
          maxBuffer: 256 * 1024 * 1024,
          timeout: this.config.gates.timeoutMinutes * 60_000,
        });
        if (run.status !== 0) {
          return [
            {
              id: "gates:main",
              rank: 3,
              kind: "main-gates",
              summary: `main (${this.mainSha.slice(0, 7)}) fails its Gates: \`${step.join(" ")}\` ${run.status === null ? "timed out" : `exited ${run.status}`}`,
              details: `The last lines of its output:\n\n${(run.stdout ?? "").trimEnd().split("\n").slice(-120).join("\n")}`,
              seenAt: this.now.toISOString(),
              paths: [""],
            },
          ];
        }
      }
      return [];
    } finally {
      spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: this.repo, stdio: "ignore" });
      await lock.release();
    }
  }

  // ---- Attempts and parking ---------------------------------------------

  private track(id: string): Tracked {
    return (this.state.items[id] ??= { attempts: 0, lastAttemptAt: null, parkedAt: null, parkedSha: null, stuckIssue: null });
  }

  /** Not parked, and never run or seen failing again since its last run. */
  private isPending(item: Item): boolean {
    const tracked = this.state.items[item.id];
    if (!tracked) return true;
    if (tracked.parkedAt) return false;
    return !tracked.lastAttemptAt || item.seenAt > tracked.lastAttemptAt;
  }

  private async forgetCleared(items: Map<string, Item>) {
    for (const [id, tracked] of Object.entries(this.state.items)) {
      if (items.has(id) || this.failedSources.has(id.split(":")[0] as Source)) continue;
      log(`${id} has cleared`);
      if (tracked.stuckIssue) await this.closeStuckIssue(tracked.stuckIssue, "This signal has cleared.");
      delete this.state.items[id];
    }
    this.save();
  }

  private async reactivateParked(items: Map<string, Item>) {
    for (const item of items.values()) {
      const tracked = this.state.items[item.id];
      if (!tracked?.parkedAt) continue;
      let reason: string | null = null;
      if (this.now.getTime() - Date.parse(tracked.parkedAt) >= this.config.parkDays * DAY) {
        reason = `it has been parked for ${this.config.parkDays} days`;
      } else if (tracked.parkedSha && tracked.parkedSha !== this.mainSha) {
        const changed = git(this.repo, "diff", "--name-only", tracked.parkedSha, this.mainSha).split("\n").filter(Boolean);
        const related = changed.find((file) => item.paths.some((path) => file.startsWith(path)));
        if (related) reason = `related code changed (${related})`;
      }
      if (!reason) continue;
      log(`${item.id} is back: ${reason}`);
      if (tracked.stuckIssue) await this.closeStuckIssue(tracked.stuckIssue, `Trying again: ${reason}.`);
      Object.assign(tracked, { attempts: 0, lastAttemptAt: null, parkedAt: null, parkedSha: null, stuckIssue: null });
    }
    this.save();
  }

  private async park(item: Item, tracked: Tracked) {
    log(`${item.id} is still failing after ${tracked.attempts} runs; parking it`);
    tracked.parkedAt = this.now.toISOString();
    tracked.parkedSha = this.mainSha;
    try {
      const issue = await this.github.post<{ number: number }>(`/repos/${this.slug}/issues`, {
        title: `Stuck: ${item.summary}`.slice(0, 200),
        labels: ["autonomy:stuck"],
        body: agentBody(
          `**${tracked.attempts} Fix runs didn't clear this ${item.kind} signal, so it is parked.** It comes back in ${this.config.parkDays} days, or sooner when related code changes on \`main\`.\n\n` +
            `- **Signal:** \`${item.id}\` (rank ${item.rank})\n- **Summary:** ${item.summary}\n\n${item.details}`,
        ),
      });
      tracked.stuckIssue = issue.number;
    } catch (error) {
      log(`couldn't open the stuck issue: ${message(error)}`);
    }
    this.save();
  }

  private async closeStuckIssue(number: number, why: string) {
    try {
      await this.github.post(`/repos/${this.slug}/issues/${number}/comments`, { body: agentBody(why) });
      await this.github.request("PATCH", `/repos/${this.slug}/issues/${number}`, { body: { state: "closed" } });
    } catch (error) {
      log(`couldn't close stuck issue #${number}: ${message(error)}`);
    }
  }

  // ---- Runs ---------------------------------------------------------------

  /** Fix and follow-up runs in the last 24 hours, the deploy watcher's included. */
  private runsToday(): number {
    const since = this.now.getTime() - DAY;
    return (this.runLines() as { loop: string; start: string; outcome: string }[])
      .filter((run) => run.loop === "fix" && Date.parse(run.start) > since && run.outcome !== "skipped-usage").length;
  }

  private runLines(): unknown[] {
    const file = join(this.stateDir, "runs.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown) : [];
  }

  /** Runs one Fix (or follow-up) run through the runner; returns its outcome. */
  private startRun(item: Item, attempt: number): string {
    const slug = item.id.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 40);
    const runItem = `${item.followUp ? "" : "signal-"}${slug}`;
    log(`starting a run for ${item.id} (rank ${item.rank}, attempt ${attempt})`);
    const before = this.runLines().length;
    spawnSync(process.execPath, [join(import.meta.dirname, "runner.ts"), "--loop", "fix", "--item", runItem, "--prompt", this.prompt(item, attempt)], {
      stdio: "inherit",
      env: this.env,
    });
    // Only the line this run wrote: a runner that died before writing one failed.
    const written = this.runLines().slice(before) as { item: string; outcome: string }[];
    return written.filter((run) => run.item === runItem).at(-1)?.outcome ?? "failed";
  }

  private prompt(item: Item, attempt: number): string {
    const tries = `This is attempt ${attempt} of ${this.config.maxAttempts}.`;
    if (item.followUp?.request) {
      return (
        `Follow up on the owner's Request, issue #${item.followUp.issue}: ${item.summary}\n\n${item.details}\n\n` +
        `Read the whole issue. A Request is approved work: do it in one PR through the Gates, or, if it crosses an Ask line, open an Ask for it instead. Either way, answer on the issue. ${tries}`
      );
    }
    if (item.followUp) {
      return (
        `Follow up on issue #${item.followUp.issue} (${item.kind === "ask-comment" ? "an Ask" : "an Idea"}): the owner commented and hasn't had an answer. ${item.summary}\n\n${item.details}\n\n` +
        `Read the whole issue and answer the owner in a comment. If the owner answered an Ask, act on the answer; if the comment changes an Idea materially, update it, which restarts its veto window. ${tries}`
      );
    }
    return (
      `Fix one Failure signal (rank ${item.rank}, ${item.kind}): ${item.summary}\n\nEvidence:\n${item.details}\n\n` +
      `Clear this signal and nothing else, in one PR through the Gates. If the fix needs an Ask, open the Ask instead. ${tries}`
    );
  }

  // ---- GitHub labels and state --------------------------------------------

  private async ensureLabels() {
    try {
      const existing = new Set((await this.github.get<{ name: string }[]>(`/repos/${this.slug}/labels`, { per_page: 100 })).map((l) => l.name));
      for (const label of LABELS) {
        if (!existing.has(label.name)) {
          log(`creating the ${label.name} label`);
          await this.github.post(`/repos/${this.slug}/labels`, label);
        }
      }
    } catch (error) {
      log(`couldn't check the labels: ${message(error)}`);
    }
  }

  private save() {
    mkdirSync(this.stateDir, { recursive: true });
    const file = join(this.stateDir, "poller-state.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(this.state, null, 2) + "\n");
    renameSync(`${file}.tmp`, file);
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

async function main(): Promise<number> {
  const env = process.env;
  const config = JSON.parse(readFileSync(env.AUTONOMY_POLLER_CONFIG || join(MACHINERY_ROOT, "autonomy/poller.json"), "utf8")) as PollerConfig;
  const repo = env.AUTONOMY_REPO || dirname(git(MACHINERY_ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  return new Poller(env, config, defaultStateDir(env), repo).run();
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[poller] ${error instanceof Error ? error.message : error}`);
      process.exit(2);
    },
  );
}
