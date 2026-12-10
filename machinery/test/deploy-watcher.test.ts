/**
 * The deploy watcher, run as a process against a stateful fake Netlify, a
 * fake site serving whichever deploy is published, fake Sentry and GitHub,
 * a local stand-in for the GitHub repo, and the stub claude for Fix runs.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startFakeServices, type FakeServices, type RecordedRequest } from "./fake-services.ts";
import { makeGitHubRepo } from "./github-repo.ts";
import { result, scriptClaude } from "./stub-claude/index.ts";
import { readSignals } from "../signals.ts";
import { readDeployState, writeDeployState, type DeployState } from "../deploy/state.ts";
import type { DeployWatcherConfig } from "../deploy-watcher.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const WATCHER = join(ROOT, "machinery/deploy-watcher.ts");
const SITE_ID = "site-1";
const CONFIG = JSON.parse(readFileSync(join(ROOT, "autonomy/deploy-watcher.json"), "utf8")) as DeployWatcherConfig;
const LINKS = CONFIG.smokeLinks;

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

interface FakeDeploy {
  id: string;
  sha: string;
  state: "building" | "ready" | "error";
  /** What the site serves while this deploy is published (or on its permalink). */
  broken?: "home" | "version";
  created_at: string;
  published_at: string | null;
}

/** Netlify's deploys, builds and publishing, as far as the watcher uses them. */
function fakeNetlify() {
  const deploys = new Map<string, FakeDeploy>();
  const site = { published: null as string | null, locked: false };
  const calls: string[] = [];
  let failLock = false;
  let created = 0;

  const view = (d: FakeDeploy) => ({
    id: d.id,
    state: d.state,
    commit_ref: d.sha,
    deploy_ssl_url: `${fake.url}/permalink`,
    created_at: d.created_at,
    published_at: d.published_at,
    error_message: d.state === "error" ? "Build script returned non-zero exit code: 2" : null,
    admin_url: `https://app.netlify.com/sites/url-explainer/deploys/${d.id}`,
  });
  const publish = (id: string) => {
    site.published = id;
    deploys.get(id)!.published_at = new Date().toISOString();
  };

  fake.respond("netlify", "GET", `/sites/${SITE_ID}/builds`, (r) => ({
    body: [...deploys.values()].filter((d) => d.sha === r.query.sha).map((d) => ({ id: `build-${d.id}`, sha: d.sha, deploy_id: d.id })),
  }));
  fake.respond("netlify", "GET", `/sites/${SITE_ID}/deploys`, () => ({
    body: [...deploys.values()].reverse().map((d) => ({ ...view(d), context: "production" })),
  }));
  fake.respond("netlify", "GET", `/sites/${SITE_ID}`, () => ({
    body: { id: SITE_ID, published_deploy: site.published ? { ...view(deploys.get(site.published)!), locked: site.locked } : null },
  }));

  const model = {
    site,
    calls,
    deploys,
    failLock: () => (failLock = true),
    /** A new deploy of `sha`, published at once if it's ready and the site isn't locked (auto-publishing). */
    add(sha: string, options: Partial<FakeDeploy> = {}) {
      const id = `deploy-${++created}`;
      const deploy: FakeDeploy = { id, sha, state: "ready", created_at: new Date(Date.now() + created).toISOString(), published_at: null, ...options };
      deploys.set(id, deploy);
      fake.respond("netlify", "GET", `/deploys/${id}`, () => ({ body: view(deploys.get(id)!) }));
      for (const action of ["lock", "unlock"]) {
        fake.respond("netlify", "POST", `/deploys/${id}/${action}`, () => {
          calls.push(`${action} ${id}`);
          if (failLock) return { status: 500, body: { message: "internal error" } };
          if (action === "lock") {
            publish(id);
            site.locked = true;
          } else {
            site.locked = false;
          }
          return { body: view(deploys.get(id)!) };
        });
      }
      if (deploy.state === "ready" && !site.locked) publish(id);
      return deploy;
    },
  };

  // The site serves whatever is published; the permalink serves the newest deploy.
  const serve = (service: "site" | "permalink", deploy: () => FakeDeploy | undefined) => {
    const routes: [string, (d: FakeDeploy) => { status?: number; body?: unknown; headers?: Record<string, string> }][] = [
      ["/", (d) => (d.broken === "home" ? { status: 500, body: "oops" } : html("URL Explainer"))],
      ["/robots.txt", () => ({ body: "User-agent: *" })],
      ["/sitemap.xml", () => ({ body: "<urlset/>", headers: { "content-type": "application/xml" } })],
      ["/api/version", (d) => ({ body: { commit: d.broken === "version" ? "something-else" : d.sha } })],
      ...LINKS.flatMap((link): [string, () => { body: unknown; headers: Record<string, string> }][] => [
        [`/s/${link.data}`, () => html(`<p>${link.text.replace(/"/g, "&quot;")}</p>`)],
        [`/s/${link.data}/og`, () => ({ body: "PNG", headers: { "content-type": "image/png" } })],
      ]),
    ];
    for (const [path, respond] of routes) {
      fake.respond(service, "GET", path, () => {
        const current = deploy();
        return current ? respond(current) : { status: 404, body: "no deploy" };
      });
    }
  };
  serve("site", () => (site.published ? deploys.get(site.published) : undefined));
  serve("permalink", () => [...deploys.values()].at(-1));
  return model;
}

const html = (body: string) => ({ body: `<!DOCTYPE html><html><body>${body}</body></html>`, headers: { "content-type": "text/html" } });

/** Sentry issues by firstRelease. */
function fakeSentry(issues: Record<string, { title: string; isUnhandled: boolean }[]> = {}) {
  fake.respond("sentry", "GET", "/api/0/projects/stefanl/javascript-nextjs/issues/", (r) => ({
    body: (issues[r.query.query?.replace("firstRelease:", "") ?? ""] ?? []).map((i, n) => ({ ...i, permalink: `https://sentry.io/issues/${n}` })),
  }));
}

function setup({ state, config = {} }: { state?: (good: FakeDeploy) => Partial<DeployState>; config?: Partial<DeployWatcherConfig> } = {}) {
  const github = makeGitHubRepo();
  const netlify = fakeNetlify();
  // The deploy that is live and known good when the test starts.
  const good = netlify.add(github.mainSha());
  const dir = mkdtempSync(join(tmpdir(), "deploy-watcher-"));
  const stateDir = join(dir, "state");
  writeDeployState(stateDir, {
    last_good_deploy_id: good.id,
    last_good_sha: good.sha,
    mode: "auto",
    last_judged_sha: good.sha,
    ...state?.(good),
  });

  const configFile = join(dir, "deploy-watcher.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      ...CONFIG,
      siteUrl: `${fake.url}/site`,
      pollSeconds: 0.05,
      detectTimeoutMinutes: 0.05,
      publishTimeoutMinutes: 0.02,
      sentryWindowMinutes: 0.005,
      sentryPollSeconds: 0.1,
      smokeAttempts: 2,
      smokeRetrySeconds: 0.05,
      requestTimeoutSeconds: 5,
      ...config,
    } satisfies DeployWatcherConfig),
  );
  const runnerConfig = join(dir, "runner.json");
  writeFileSync(
    runnerConfig,
    JSON.stringify({ usageGate: false, usageLimit: 0.9, pingModel: "haiku", timeoutMinutes: 1, maxTurns: 5, stopGraceSeconds: 1, killGraceSeconds: 1, lockPollSeconds: 0.1, setup: [] }),
  );
  // The Netlify CLI, for build logs.
  const bin = join(dir, "bin");
  spawnSync("mkdir", ["-p", bin]);
  writeFileSync(join(bin, "netlify"), '#!/bin/sh\necho \'{"message":"next build"}\'\necho \'{"message":"Type error: x is not a string"}\'\n');
  chmodSync(join(bin, "netlify"), 0o755);
  const claude = scriptClaude([[{ emit: result({ text: "Reverted the bad commit." }) }]]);

  return {
    github,
    netlify,
    good,
    stateDir,
    claude,
    deployState: () => readDeployState(stateDir)!,
    signals: () => readSignals(stateDir),
    runLog: () => {
      const file = join(stateDir, "runs.jsonl");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    },
    start(args: string[] = []) {
      const child = spawn(process.execPath, [WATCHER, ...args], {
        env: {
          ...process.env,
          ...fake.env,
          ...claude.env,
          PATH: `${bin}:${claude.env.PATH}`,
          NETLIFY_SITE_ID: SITE_ID,
          AUTONOMY_REPO: github.repo,
          AUTONOMY_STATE_DIR: stateDir,
          AUTONOMY_DEPLOY_CONFIG: configFile,
          AUTONOMY_CONFIG: runnerConfig,
        },
      });
      let output = "";
      child.stdout.on("data", (c) => (output += c));
      child.stderr.on("data", (c) => (output += c));
      return new Promise<{ code: number | null; output: string }>((r) => child.on("close", (code) => r({ code, output })));
    },
  };
}

const netlifyWrites = (requests: RecordedRequest[]) => requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);

test("a passing deploy becomes the last good deploy", async () => {
  const s = setup();
  fakeSentry();
  const sha = s.github.push("v2\n");
  const deploy = s.netlify.add(sha);

  const { code, output } = await s.start();

  assert.equal(code, 0, output);
  assert.deepEqual(s.deployState(), { last_good_deploy_id: deploy.id, last_good_sha: sha, mode: "auto", last_judged_sha: sha });
  assert.deepEqual(netlifyWrites(fake.requests("netlify")), []);
  assert.deepEqual(s.signals(), []);
  assert.equal(existsSync(join(s.stateDir, "deploy-watch")), false);

  const smoked = fake.requests("site").map((r) => r.path);
  for (const path of ["/", "/robots.txt", "/sitemap.xml", "/api/version", `/s/${LINKS[0].data}`, `/s/${LINKS[1].data}/og`]) assert.ok(smoked.includes(path), path);
  assert.ok(fake.requests("site").every((r) => r.query.smoke), "every smoke request is cache-busted");
  assert.equal(fake.requests("sentry")[0].query.query, `firstRelease:${sha}`);
});

test("a commit already judged is left alone", async () => {
  const s = setup();
  const { code } = await s.start();
  assert.equal(code, 0);
  assert.equal(fake.requests().length, 0);
});

test("it holds the deploy-watch file while it watches", async () => {
  const s = setup({ config: { sentryWindowMinutes: 0.03 } });
  fakeSentry();
  s.netlify.add(s.github.push("v2\n"));
  const run = s.start();
  let seen = false;
  for (let i = 0; i < 40 && !seen; i++) {
    seen = existsSync(join(s.stateDir, "deploy-watch"));
    await sleep(25);
  }
  await run;
  assert.ok(seen);
  assert.equal(existsSync(join(s.stateDir, "deploy-watch")), false);
});

for (const [what, broken] of [
  ["a failing page", "home"],
  ["/api/version reporting another commit", "version"],
] as const) {
  test(`a smoke failure (${what}) rolls back: lock on the last good deploy, verify, and a Fix run`, async () => {
    const s = setup();
    fakeSentry();
    const sha = s.github.push("v2\n");
    s.netlify.add(sha, { broken });

    const { code, output } = await s.start();

    assert.equal(code, 0, output);
    assert.deepEqual(s.netlify.calls, [`lock ${s.good.id}`]);
    assert.deepEqual(s.netlify.site, { published: s.good.id, locked: true });
    assert.deepEqual(s.deployState(), { last_good_deploy_id: s.good.id, last_good_sha: s.good.sha, mode: "locked", last_judged_sha: sha });

    const [signal] = s.signals();
    assert.equal(signal.priority, 1);
    assert.equal(signal.kind, "production-broken");
    assert.match(signal.details, /smoke checks failed/);

    const [fixRun] = s.runLog();
    assert.equal(fixRun.loop, "fix");
    assert.equal(fixRun.item, `rollback-${sha.slice(0, 7)}`);
    const [call] = s.claude.invocations();
    assert.match(call.args[1], /^Production broken \(priority 1\): commit [0-9a-f]{40} was rolled back/);
    assert.match(call.args[1], /First revert/);
  });
}

test("a new unhandled issue first seen in the release, inside the window, rolls back", async () => {
  const s = setup();
  const sha = s.github.push("v2\n");
  fakeSentry({ [sha]: [{ title: "TypeError: x is undefined", isUnhandled: true }] });
  s.netlify.add(sha);

  await s.start();

  assert.deepEqual(s.netlify.calls, [`lock ${s.good.id}`]);
  assert.equal(s.deployState().mode, "locked");
  assert.match(s.signals()[0].details, /TypeError: x is undefined/);
  assert.equal(s.runLog().length, 1);
});

test("a handled issue in the release doesn't roll back", async () => {
  const s = setup();
  const sha = s.github.push("v2\n");
  fakeSentry({ [sha]: [{ title: "Captured: fetch failed", isUnhandled: false }] });
  s.netlify.add(sha);

  await s.start();

  assert.deepEqual(s.netlify.calls, []);
  assert.equal(s.deployState().last_good_sha, sha);
});

test("while locked, a fix deploy that passes on its own URL is published and the site unlocked", async () => {
  const s = setup({ state: () => ({ mode: "locked" }) });
  fakeSentry();
  s.netlify.site.locked = true;
  const sha = s.github.push("revert\n");
  const fix = s.netlify.add(sha);
  assert.equal(s.netlify.site.published, s.good.id, "locked: the fix built but didn't publish");

  const { code, output } = await s.start();

  assert.equal(code, 0, output);
  assert.ok(fake.requests("permalink").some((r) => r.path === "/api/version"), "smoked on its own URL first");
  assert.deepEqual(s.netlify.calls, [`lock ${fix.id}`, `unlock ${fix.id}`]);
  assert.deepEqual(s.netlify.site, { published: fix.id, locked: false });
  assert.deepEqual(s.deployState(), { last_good_deploy_id: fix.id, last_good_sha: sha, mode: "auto", last_judged_sha: sha });
});

test("while locked, a fix deploy that fails its smoke checks is never published and the site stays locked", async () => {
  const s = setup({ state: () => ({ mode: "locked" }) });
  fakeSentry();
  s.netlify.site.locked = true;
  const sha = s.github.push("bad fix\n");
  s.netlify.add(sha, { broken: "home" });

  await s.start();

  assert.deepEqual(s.netlify.calls, []);
  assert.deepEqual(s.netlify.site, { published: s.good.id, locked: true });
  assert.equal(s.deployState().mode, "locked");
  assert.equal(s.deployState().last_judged_sha, sha);
  assert.equal(s.signals()[0].kind, "fix-deploy-failed");
});

test("a failed build becomes a Failure signal with its log, and nothing is rolled back", async () => {
  const s = setup();
  const sha = s.github.push("v2\n");
  s.netlify.add(sha, { state: "error" });

  const { code } = await s.start();

  assert.equal(code, 0);
  assert.deepEqual(netlifyWrites(fake.requests("netlify")), []);
  const [signal] = s.signals();
  assert.equal(signal.priority, 3);
  assert.equal(signal.kind, "netlify-build-failed");
  assert.match(signal.summary, /Build script returned non-zero exit code: 2/);
  assert.match(signal.details, /Type error: x is not a string/);
  assert.equal(s.deployState().last_judged_sha, sha);
  assert.equal(s.deployState().last_good_sha, s.good.sha);
  assert.equal(s.runLog().length, 0, "no Fix run: production is unaffected");
});

test("a failing lock call opens an autonomy:stuck issue, and the watcher stops", async () => {
  const s = setup();
  fakeSentry();
  fake.respond("github", "POST", "/repos/owner/repo/issues", { status: 201, body: { number: 50 } });
  s.netlify.failLock();
  const sha = s.github.push("v2\n");
  s.netlify.add(sha, { broken: "home" });

  const { code } = await s.start();

  assert.equal(code, 1);
  assert.equal(s.deployState().mode, "stuck");
  const [issue] = fake.requests("github");
  const body = issue.body as { title: string; labels: string[]; body: string };
  assert.deepEqual(body.labels, ["autonomy:stuck"]);
  assert.match(body.title, /Rollback failed/);
  assert.match(body.body, /^🤖 /);
  assert.match(body.body, /<!-- autonomy-system -->/);
  assert.match(body.body, /locking the last good deploy/);
  assert.equal(s.runLog().length, 0);

  // Stopped: a newer commit isn't even looked at.
  s.netlify.add(s.github.push("v3\n"));
  fake.reset();
  await s.start();
  assert.equal(fake.requests().length, 0);
});

test("with no last good deploy to return to, a bad deploy is stuck", async () => {
  const s = setup({ state: () => ({ last_good_deploy_id: null, last_good_sha: null }) });
  fakeSentry();
  fake.respond("github", "POST", "/repos/owner/repo/issues", { status: 201, body: {} });
  s.netlify.add(s.github.push("v2\n"), { broken: "home" });

  assert.equal((await s.start()).code, 1);
  assert.equal(s.deployState().mode, "stuck");
  assert.match((fake.requests("github")[0].body as { body: string }).body, /no last good deploy/);
});

test("if a newer deploy was published first, that one is judged", async () => {
  const s = setup();
  fakeSentry();
  const older = s.github.push("v2\n");
  s.netlify.add(older, { state: "ready" });
  const newer = s.github.push("v3\n");
  const newest = s.netlify.add(newer);

  await s.start(["--sha", older]);

  assert.equal(s.deployState().last_good_deploy_id, newest.id);
  assert.equal(s.deployState().last_judged_sha, newer);
});

/** For the drill: a second deploy, live and judged good, after the setup's first one. */
function drillSetup(previous: Partial<FakeDeploy> = {}) {
  const s = setup();
  Object.assign(s.good, previous);
  const sha = s.github.push("v2\n");
  const current = s.netlify.add(sha);
  writeDeployState(s.stateDir, { last_good_deploy_id: current.id, last_good_sha: sha, mode: "auto", last_judged_sha: sha });
  // What /api/version reported while each deploy was published.
  const versions: string[] = [];
  fake.respond("site", "GET", "/api/version", () => {
    const published = s.netlify.deploys.get(s.netlify.site.published!)!;
    versions.push(published.sha);
    return { body: { commit: published.broken === "version" ? "something-else" : published.sha } };
  });
  return { ...s, previous: s.good, current, versions };
}

test("the rollback drill locks the previous deploy, checks /api/version, then rolls forward and unlocks", async () => {
  const s = drillSetup();

  const { code, output } = await s.start(["--drill"]);

  assert.equal(code, 0, output);
  assert.deepEqual(s.netlify.calls, [`lock ${s.previous.id}`, `lock ${s.current.id}`, `unlock ${s.current.id}`]);
  assert.ok(s.versions.includes(s.previous.sha), "/api/version was checked on the previous deploy");
  assert.equal(s.versions.at(-1), s.current.sha, "and on the current one after rolling forward");
  assert.deepEqual(s.netlify.site, { published: s.current.id, locked: false });
  assert.deepEqual(s.deployState(), { last_good_deploy_id: s.current.id, last_good_sha: s.current.sha, mode: "auto", last_judged_sha: s.current.sha });
  assert.deepEqual(s.signals(), [], "a drill raises no signal");
  assert.equal(s.runLog().length, 0, "and starts no Fix run");
  assert.match(output, /drill passed/);
});

test("a drill whose previous deploy fails its checks still rolls forward, and fails", async () => {
  const s = drillSetup({ broken: "version" });

  const { code, output } = await s.start(["--drill"]);

  assert.equal(code, 1, output);
  assert.deepEqual(s.netlify.calls, [`lock ${s.previous.id}`, `lock ${s.current.id}`, `unlock ${s.current.id}`]);
  assert.deepEqual(s.netlify.site, { published: s.current.id, locked: false });
  assert.equal(s.deployState().mode, "auto");
  assert.match(output, /drill failed: the previous deploy failed its checks:\n- \/api\/version: reports something-else/);
});

test("the drill runs only when the live deploy is the judged last good one", async () => {
  const s = drillSetup();
  s.netlify.add(s.github.push("v3\n"));

  const { code, output } = await s.start(["--drill"]);

  assert.equal(code, 1);
  assert.match(output, /isn't the last good deploy/);
  assert.deepEqual(s.netlify.calls, []);
});

test("the drill and the watcher each stand aside while the other holds the deploy-watch file", async () => {
  const s = drillSetup();
  writeFileSync(join(s.stateDir, "deploy-watch"), `${process.pid} drill\n`);

  const drill = await s.start(["--drill"]);
  assert.equal(drill.code, 1);
  assert.match(drill.output, /another watch or drill is under way/);

  s.netlify.add(s.github.push("v3\n"));
  const watch = await s.start();
  assert.equal(watch.code, 0);
  assert.match(watch.output, /another watch or drill is under way/);
  assert.deepEqual(s.netlify.calls, []);
  assert.equal(readFileSync(join(s.stateDir, "deploy-watch"), "utf8"), `${process.pid} drill\n`, "the holder's file is left alone");

  // A file left by a process that has ended is no obstacle.
  writeFileSync(join(s.stateDir, "deploy-watch"), "999999999 drill\n");
  assert.equal((await s.start(["--drill"])).code, 1, "main moved, so the live deploy isn't the last good one");
  assert.doesNotMatch((await s.start(["--drill"])).output, /under way/);
});

test("the smoke links are Compatibility corpus entries, one per format", async () => {
  const { SHARE_LINKS } = (await import(join(ROOT, "e2e/corpus/share-links.ts"))) as {
    SHARE_LINKS: { name: string; format: string; data: string; texts: string[] }[];
  };
  const formats = new Set<string>();
  for (const link of LINKS) {
    const entry = SHARE_LINKS.find((e) => e.name === link.name);
    assert.ok(entry, link.name);
    assert.equal(entry.data, link.data);
    assert.ok(entry.texts.includes(link.text));
    formats.add(entry.format);
  }
  assert.deepEqual([...formats].sort(), [...new Set(SHARE_LINKS.map((e) => e.format))].sort());
});

test("the watcher's timer and service pass systemd-analyze verify", () => {
  const dir = mkdtempSync(join(tmpdir(), "units-"));
  for (const unit of ["autonomy-deploy-watch.service", "autonomy-deploy-watch.timer"]) copyFileSync(join(ROOT, "machinery/systemd", unit), join(dir, unit));
  const verify = spawnSync("systemd-analyze", ["--user", "verify", join(dir, "autonomy-deploy-watch.service"), join(dir, "autonomy-deploy-watch.timer")], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stderr, "");
});
