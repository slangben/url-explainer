/**
 * The deploy watcher: a plain script (no Claude) that judges every deploy of
 * `main`, the owner's pushes included, and rolls production back when one is
 * bad. A timer starts it every few minutes:
 *
 *   node machinery/deploy-watcher.ts [--sha <commit> | --drill]
 *
 * If the newest commit on `main` (or --sha) hasn't been judged yet, it:
 * 1. detects its deploy: builds?sha= → deploys/{id} → ready (or error), then
 *    waits until it is published (judging a newer one instead if that was
 *    published first);
 * 2. runs the smoke checks on the site;
 * 3. watches Sentry until 15 minutes after publish: a new unhandled issue
 *    first seen in this release is bad;
 * 4. on a failure, rolls back: `lock` on the last good deploy, verifies the
 *    published deploy, `locked` and /api/version, re-runs the smoke checks,
 *    raises a "production broken" signal and runs a Fix run straight away;
 * 5. while locked, rolls forward: smokes the next deploy on its own URL, then
 *    `lock`s it and `unlock`s, then watches it as above. It never unlocks
 *    without a passing deploy;
 * 6. turns a failed build into a Failure signal with the build log, with no
 *    rollback;
 * 7. if a rollback fails, opens an `autonomy:stuck` issue and stops: in
 *    `stuck` mode it does nothing until the owner resets deploy-state.json.
 *
 * With --drill it rehearses a rollback on production instead: it locks the
 * deploy before the last good one, checks it (/api/version included), then
 * rolls forward to the last good deploy and unlocks. No signal, no Fix run.
 *
 * While it watches it holds the deploy-watch file, and its state
 * (deploy-state.json) tells the merge-guard what has been judged.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { netlify } from "./services/netlify.ts";
import { sentry } from "./services/sentry.ts";
import { github } from "./services/github.ts";
import { required, type JsonApi } from "./services/http.ts";
import { DEPLOY_WATCH_FILE, stateDir as defaultStateDir } from "./hooks/merge-guard.ts";
import { repoSlug } from "./hooks/hook.ts";
import { agentBody } from "./github/marker.ts";
import { raiseSignal } from "./signals.ts";
import { readDeployState, writeDeployState, type DeployState } from "./deploy/state.ts";
import { smokeCheck, type SmokeLink } from "./deploy/smoke.ts";

const MACHINERY_ROOT = resolve(import.meta.dirname, "..");

export interface DeployWatcherConfig {
  siteUrl: string;
  pollSeconds: number;
  detectTimeoutMinutes: number;
  publishTimeoutMinutes: number;
  sentryWindowMinutes: number;
  sentryPollSeconds: number;
  smokeAttempts: number;
  smokeRetrySeconds: number;
  requestTimeoutSeconds: number;
  smokeLinks: SmokeLink[];
}

interface Deploy {
  id: string;
  state: string;
  commit_ref: string | null;
  deploy_ssl_url: string;
  published_at: string | null;
  created_at: string;
  error_message?: string | null;
  admin_url?: string;
  locked?: boolean | null;
}

const log = (message: string) => console.log(`[deploy-watcher] ${message}`);
const short = (sha: string | null | undefined) => (sha ?? "?").slice(0, 7);

class Watcher {
  private readonly netlify: JsonApi;
  private readonly siteId: string;
  private readonly sentry: JsonApi;
  private readonly env: NodeJS.ProcessEnv;
  private readonly state: string;
  private readonly repo: string;
  private readonly config: DeployWatcherConfig;
  private deployState: DeployState;

  constructor(env: NodeJS.ProcessEnv, config: DeployWatcherConfig, state: string, repo: string) {
    this.env = env;
    this.config = config;
    this.state = state;
    this.repo = repo;
    this.netlify = netlify(env);
    this.siteId = required(env, "NETLIFY_SITE_ID");
    this.sentry = sentry(env);
    this.deployState = readDeployState(state) ?? { last_good_deploy_id: null, last_good_sha: null, mode: "auto", last_judged_sha: null };
  }

  async run(requestedSha?: string): Promise<number> {
    if (this.deployState.mode === "stuck") {
      log("stuck after a failed rollback; doing nothing until the owner resets deploy-state.json");
      return 0;
    }
    const sha = requestedSha ?? git(this.repo, "ls-remote", "origin", "refs/heads/main").split(/\s/)[0];
    if (!sha) throw new Error("couldn't read main from origin");
    if (sha === this.deployState.last_judged_sha) return 0;

    const marker = join(this.state, DEPLOY_WATCH_FILE);
    if (heldByAnother(marker)) {
      log("another watch or drill is under way; leaving it alone");
      return 0;
    }
    writeFileSync(marker, `${process.pid} ${sha}\n`);
    let fixRun: { sha: string; reason: string } | null = null;
    try {
      log(`judging ${short(sha)}`);
      const result = await this.judge(sha);
      if (typeof result !== "number") {
        fixRun = result;
        return 0;
      }
      return result;
    } finally {
      // Released before the Fix run, which needs to merge its revert.
      release(marker);
      if (fixRun) this.startFixRun(fixRun.sha, fixRun.reason);
    }
  }

  /** The rollback drill: 0 if every step held. Production is back on the last good deploy either way, or stuck. */
  async drill(): Promise<number> {
    const marker = join(this.state, DEPLOY_WATCH_FILE);
    if (heldByAnother(marker)) {
      log("no drill: another watch or drill is under way");
      return 1;
    }
    const { last_good_deploy_id: goodId, last_good_sha: goodSha, mode } = this.deployState;
    const live = (await this.netlify.get<{ published_deploy?: Deploy }>(`/sites/${this.siteId}`)).published_deploy;
    if (mode !== "auto" || !goodId || !goodSha || live?.id !== goodId || live.locked) {
      log(`no drill: the live deploy (${short(live?.commit_ref)}) isn't the last good deploy (${short(goodSha)}), or production isn't on auto-publishing. Let the watcher judge main first.`);
      return 1;
    }
    const deploys = await this.netlify.get<(Deploy & { context?: string })[]>(`/sites/${this.siteId}/deploys`, { per_page: 50 });
    const previous = deploys.find((d) => d.context === "production" && d.state === "ready" && d.id !== goodId && Date.parse(d.created_at) < Date.parse(live.created_at));
    if (!previous) {
      log("no drill: there is no earlier production deploy to roll back to");
      return 1;
    }

    writeFileSync(marker, `${process.pid} drill\n`);
    try {
      log(`drill: locking production on the previous deploy ${short(previous.commit_ref)} (${previous.id})`);
      let failure: string | null = null;
      try {
        await this.netlify.post(`/deploys/${previous.id}/lock`);
        this.save({ mode: "locked" });
        const published = await this.waitForSite((site) => site.published_deploy?.id === previous.id && site.published_deploy?.locked === true);
        if (!published) failure = `after the lock call, ${previous.id} wasn't the published, locked deploy`;
        else {
          const failures = await smokeCheck(this.config.siteUrl, previous.commit_ref ?? "", this.smokeOptions());
          if (failures.length) failure = `the previous deploy failed its checks:\n- ${failures.join("\n- ")}`;
          else log(`drill: ${short(previous.commit_ref)} is live and locked, and passes its checks (/api/version included)`);
        }
      } catch (error) {
        failure = `locking ${previous.id} failed: ${message(error)}`;
      }

      log(`drill: rolling forward to ${short(goodSha)} and unlocking`);
      try {
        await this.netlify.post(`/deploys/${goodId}/lock`);
        await this.netlify.post(`/deploys/${goodId}/unlock`);
      } catch (error) {
        return this.stuck(goodSha, "the rollback drill", `rolling forward to ${goodId} and unlocking failed: ${message(error)}`);
      }
      const unlocked = await this.waitForSite((site) => site.published_deploy?.id === goodId && !site.published_deploy?.locked);
      if (!unlocked) return this.stuck(goodSha, "the rollback drill", `after lock and unlock, ${goodId} wasn't the published, unlocked deploy`);
      this.save({ mode: "auto" });
      const after = await smokeCheck(this.config.siteUrl, goodSha, this.smokeOptions());
      if (after.length) failure = `after rolling forward, ${short(goodSha)} fails its checks:\n- ${after.join("\n- ")}`;

      if (failure) {
        log(`drill failed: ${failure}`);
        return 1;
      }
      log(`drill passed: production is back on ${short(goodSha)}, unlocked, and passes its checks`);
      return 0;
    } finally {
      release(marker);
    }
  }

  /** 0 or 1 to exit with, or a Fix run to start after the watch. */
  private async judge(sha: string): Promise<number | { sha: string; reason: string }> {
    const deploy = await this.detect(sha);
    if (!deploy) {
      raiseSignal(this.state, {
        id: `no-deploy-${sha}`,
        priority: 3,
        kind: "netlify-no-deploy",
        sha,
        summary: `Netlify built no deploy for ${short(sha)} within ${this.config.detectTimeoutMinutes} minutes`,
        details: "No build for this commit appeared, or it never finished.",
      });
      this.save({ last_judged_sha: sha });
      return 1;
    }
    if (deploy.state === "error") {
      log(`the build of ${short(sha)} failed; raising a Failure signal`);
      raiseSignal(this.state, {
        id: `build-failed-${sha}`,
        priority: 3,
        kind: "netlify-build-failed",
        sha,
        summary: `The Netlify build of ${short(sha)} failed: ${deploy.error_message ?? "no message"}`,
        details: `Deploy ${deploy.id} (${deploy.admin_url ?? "no admin URL"}).\n\nBuild log:\n${this.buildLog(deploy.id)}`,
      });
      this.save({ last_judged_sha: sha });
      return 0;
    }
    if (this.deployState.mode === "locked") return this.rollForward(deploy, sha);

    const published = await this.waitForPublish(deploy);
    if (!published) {
      raiseSignal(this.state, {
        id: `not-published-${sha}`,
        priority: 3,
        kind: "netlify-not-published",
        sha,
        summary: `The deploy of ${short(sha)} was ready but not published within ${this.config.publishTimeoutMinutes} minutes`,
        details: `Deploy ${deploy.id} (${deploy.admin_url ?? "no admin URL"}).`,
      });
      this.save({ last_judged_sha: sha });
      return 1;
    }
    return this.watchLive(published);
  }

  /** Smoke the published deploy, then watch Sentry; mark it good, or roll back. */
  private async watchLive(deploy: Deploy): Promise<number | { sha: string; reason: string }> {
    const sha = deploy.commit_ref ?? "";
    const failures = await smokeCheck(this.config.siteUrl, sha, this.smokeOptions());
    if (failures.length) return this.rollback(sha, `the smoke checks failed:\n- ${failures.join("\n- ")}`);

    log(`${short(sha)} passed its smoke checks; watching Sentry`);
    const issues = await this.sentryWatch(sha, deploy.published_at);
    if (issues.length) {
      return this.rollback(sha, `new unhandled Sentry issues first seen in ${short(sha)}:\n- ${issues.map((i) => `${i.title} (${i.permalink})`).join("\n- ")}`);
    }

    log(`${short(sha)} is good`);
    this.save({ last_good_deploy_id: deploy.id, last_good_sha: sha, last_judged_sha: sha });
    return 0;
  }

  private async rollback(badSha: string, reason: string): Promise<number | { sha: string; reason: string }> {
    const { last_good_deploy_id: goodId, last_good_sha: goodSha } = this.deployState;
    log(`${short(badSha)} is bad (${reason.split("\n")[0]}); rolling back`);
    if (!goodId || !goodSha) return this.stuck(badSha, reason, "there is no last good deploy to roll back to");

    try {
      await this.netlify.get(`/deploys/${goodId}`);
    } catch (error) {
      return this.stuck(badSha, reason, `the last good deploy ${goodId} can't be found (past Netlify's retention?): ${message(error)}`);
    }
    try {
      await this.netlify.post(`/deploys/${goodId}/lock`);
    } catch (error) {
      return this.stuck(badSha, reason, `locking the last good deploy ${goodId} failed: ${message(error)}`);
    }
    this.save({ mode: "locked", last_judged_sha: badSha });

    const published = await this.waitForSite((site) => site.published_deploy?.id === goodId && site.published_deploy?.locked === true);
    if (!published) return this.stuck(badSha, reason, `after the lock call, ${goodId} wasn't the published, locked deploy`);
    const failures = await smokeCheck(this.config.siteUrl, goodSha, this.smokeOptions());
    if (failures.length) return this.stuck(badSha, reason, `after rolling back to ${short(goodSha)}, the smoke checks still fail:\n- ${failures.join("\n- ")}`);

    log(`rolled back to ${short(goodSha)} and locked`);
    raiseSignal(this.state, {
      id: `production-broken-${badSha}`,
      priority: 1,
      kind: "production-broken",
      sha: badSha,
      summary: `Production was broken by ${short(badSha)} and rolled back to ${short(goodSha)}`,
      details: reason,
    });
    return { sha: badSha, reason };
  }

  /** While locked: a deploy that passes on its own URL is published and auto-publishing restored. */
  private async rollForward(deploy: Deploy, mainSha: string): Promise<number | { sha: string; reason: string }> {
    const sha = deploy.commit_ref ?? mainSha;
    log(`locked; smoke-testing ${short(sha)} on its own URL`);
    const failures = await smokeCheck(deploy.deploy_ssl_url, sha, this.smokeOptions());
    if (failures.length) {
      raiseSignal(this.state, {
        id: `fix-deploy-failed-${sha}`,
        priority: 3,
        kind: "fix-deploy-failed",
        sha,
        summary: `While production is locked, the deploy of ${short(sha)} failed its smoke checks, so it stays unpublished`,
        details: failures.join("\n"),
      });
      this.save({ last_judged_sha: mainSha });
      return 0;
    }
    try {
      await this.netlify.post(`/deploys/${deploy.id}/lock`);
      await this.netlify.post(`/deploys/${deploy.id}/unlock`);
    } catch (error) {
      return this.stuck(sha, "rolling forward", `publishing ${deploy.id} and unlocking failed: ${message(error)}`);
    }
    const unlocked = await this.waitForSite((site) => site.published_deploy?.id === deploy.id && !site.published_deploy?.locked);
    if (!unlocked) return this.stuck(sha, "rolling forward", `after lock and unlock, ${deploy.id} wasn't the published, unlocked deploy`);
    log(`rolled forward to ${short(sha)}; auto-publishing is back on`);
    this.save({ mode: "auto" });
    return this.watchLive({ ...deploy, published_at: unlocked.published_deploy?.published_at ?? new Date().toISOString() });
  }

  private async stuck(sha: string, reason: string, failure: string): Promise<number> {
    log(`stuck: ${failure}`);
    this.save({ mode: "stuck" });
    try {
      const slug = repoSlug(this.repo);
      await github(this.env).post(`/repos/${slug}/issues`, {
        title: `Rollback failed for ${short(sha)}`,
        labels: ["autonomy:stuck"],
        body: agentBody(
          `**The deploy watcher couldn't roll production back, and has stopped.** Check the site now: Netlify's and Sentry's own alerts may already have reached you.\n\n` +
            `- **Commit:** ${sha}\n- **Why it was rolling back:** ${reason}\n- **What failed:** ${failure}\n\n` +
            `The watcher does nothing until \`mode\` in \`~/.local/state/autonomy/deploy-state.json\` is set back to \`auto\` (or \`locked\`, if the site is locked on a good deploy).`,
        ),
      });
    } catch (error) {
      log(`couldn't open the stuck issue: ${message(error)}`);
    }
    return 1;
  }

  private startFixRun(sha: string, reason: string) {
    log(`starting a Fix run for ${short(sha)}`);
    const prompt =
      `Production broken (priority 1): commit ${sha} was rolled back on Netlify, and production is locked on the last good deploy (${this.deployState.last_good_sha}).\n\n` +
      `Why: ${reason}\n\n` +
      `First revert ${sha} on main through the Gates, so main matches production. Then open an issue re-queuing the original change, with this evidence. The deploy watcher publishes the revert and unlocks the site once its deploy passes.`;
    spawnSync(process.execPath, [join(import.meta.dirname, "runner.ts"), "--loop", "fix", "--item", `rollback-${short(sha)}`, "--prompt", prompt], {
      stdio: "inherit",
      env: this.env,
    });
  }

  private async detect(sha: string): Promise<Deploy | null> {
    const deadline = Date.now() + this.config.detectTimeoutMinutes * 60_000;
    while (Date.now() < deadline) {
      const builds = await this.netlify.get<{ deploy_id?: string }[]>(`/sites/${this.siteId}/builds`, { sha });
      const deployId = builds.find((b) => b.deploy_id)?.deploy_id;
      if (deployId) {
        const deploy = await this.netlify.get<Deploy>(`/deploys/${deployId}`);
        if (deploy.state === "ready" || deploy.state === "error") return deploy;
      }
      await sleep(this.config.pollSeconds * 1000);
    }
    return null;
  }

  /** Our deploy once published, or a newer one published before it. */
  private async waitForPublish(deploy: Deploy): Promise<Deploy | null> {
    const site = await this.waitForSite(
      (s) => s.published_deploy?.id === deploy.id || Date.parse(s.published_deploy?.created_at ?? "") > Date.parse(deploy.created_at),
      this.config.publishTimeoutMinutes,
    );
    if (!site) return null;
    if (site.published_deploy?.id === deploy.id) return { ...deploy, published_at: site.published_deploy.published_at ?? deploy.published_at };
    log(`a newer deploy (${short(site.published_deploy?.commit_ref)}) was published first; judging that one`);
    return this.netlify.get<Deploy>(`/deploys/${site.published_deploy?.id}`);
  }

  private async waitForSite(
    ok: (site: { published_deploy?: Deploy }) => boolean,
    minutes = this.config.publishTimeoutMinutes,
  ): Promise<{ published_deploy?: Deploy } | null> {
    const deadline = Date.now() + minutes * 60_000;
    for (;;) {
      const site = await this.netlify.get<{ published_deploy?: Deploy }>(`/sites/${this.siteId}`);
      if (ok(site)) return site;
      if (Date.now() >= deadline) return null;
      await sleep(this.config.pollSeconds * 1000);
    }
  }

  /** New unhandled issues first seen in this release, checked until the window after publish closes. */
  private async sentryWatch(sha: string, publishedAt: string | null) {
    const org = this.env.SENTRY_ORG || "stefanl";
    const project = this.env.SENTRY_PROJECT || "javascript-nextjs";
    const windowEnd = Date.parse(publishedAt ?? new Date().toISOString()) + this.config.sentryWindowMinutes * 60_000;
    for (;;) {
      const issues = await this.sentry.get<{ title: string; permalink: string; isUnhandled?: boolean }[]>(
        `/projects/${org}/${project}/issues/`,
        { query: `firstRelease:${sha}`, statsPeriod: "24h" },
      );
      const unhandled = issues.filter((issue) => issue.isUnhandled);
      if (unhandled.length || Date.now() >= windowEnd) return unhandled;
      await sleep(Math.max(0, Math.min(this.config.sentryPollSeconds * 1000, windowEnd - Date.now())));
    }
  }

  /** The build log, from the Netlify CLI (the API has no endpoint for it). */
  private buildLog(deployId: string): string {
    try {
      const output = execFileSync("netlify", ["logs", "--source", "deploy", "--deploy-id", deployId, "--since", "7d", "--json", "--auth", this.env.NETLIFY_AUTH_TOKEN ?? ""], {
        encoding: "utf8",
        timeout: 120_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return output.trim().split("\n").slice(-200).join("\n");
    } catch (error) {
      return `(build log unavailable: ${message(error)})`;
    }
  }

  private smokeOptions() {
    return {
      links: this.config.smokeLinks,
      attempts: this.config.smokeAttempts,
      retrySeconds: this.config.smokeRetrySeconds,
      requestTimeoutSeconds: this.config.requestTimeoutSeconds,
    };
  }

  private save(changes: Partial<DeployState>) {
    this.deployState = { ...this.deployState, ...changes };
    writeDeployState(this.state, this.deployState);
  }
}

/** Whether the deploy-watch file is held by another process that is still running. */
function heldByAnother(marker: string): boolean {
  const pid = holder(marker);
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function holder(marker: string): number | null {
  try {
    return Number(readFileSync(marker, "utf8").split(" ")[0]) || null;
  } catch {
    return null;
  }
}

/** Removes the deploy-watch file, if this process holds it. */
function release(marker: string) {
  if (holder(marker) === process.pid) rmSync(marker, { force: true });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.split("\n")[0] : String(error);
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { sha: { type: "string" }, drill: { type: "boolean" } } });
  const env = process.env;
  const config = JSON.parse(readFileSync(env.AUTONOMY_DEPLOY_CONFIG || join(MACHINERY_ROOT, "autonomy/deploy-watcher.json"), "utf8")) as DeployWatcherConfig;
  const repo = env.AUTONOMY_REPO || dirname(git(MACHINERY_ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const watcher = new Watcher(env, config, defaultStateDir(env), repo);
  return values.drill ? watcher.drill() : watcher.run(values.sha);
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[deploy-watcher] ${error instanceof Error ? error.message : error}`);
      process.exit(2);
    },
  );
}
