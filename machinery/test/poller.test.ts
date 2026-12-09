/**
 * The signal poller, run as a process against fake Sentry and GitHub, the
 * deploy watcher's state files, a local stand-in for the GitHub repo, a stub
 * Gate runner, and the stub claude for the runs it starts.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFakeServices, type FakeServices } from "./fake-services.ts";
import { makeGitHubRepo } from "./github-repo.ts";
import { result, scriptClaude } from "./stub-claude/index.ts";
import { raiseSignal } from "../signals.ts";
import { writeDeployState } from "../deploy/state.ts";
import { AGENT_MARKER } from "../github/marker.ts";
import type { PollerConfig } from "../poller.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const POLLER = join(ROOT, "machinery/poller.ts");
const REPO = "/repos/owner/repo";
const SENTRY_ISSUES = "/api/0/projects/stefanl/javascript-nextjs/issues/";
const GOOD_SHA = "a".repeat(40);
const LONG_AGO = "2026-01-01T00:00:00Z";

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

const marked = (text: string) => `🤖 ${text}\n\n${AGENT_MARKER}`;

interface FakeIssue {
  number: number;
  title: string;
  body: string;
  created_at: string;
  labels: string[];
  comments?: { body: string; created_at: string }[];
  pull_request?: boolean;
}

/** GitHub: labels, issues and their comments, Dependabot alerts. */
function fakeGitHub({ labels = [] as string[], issues = [] as FakeIssue[], alerts = [] as { ghsa: string; severity: string }[] } = {}) {
  const model = { labels: new Set(labels), created: [] as { title: string; labels: string[]; body: string }[], comments: [] as string[], closed: [] as number[] };
  let next = 100;
  fake.respond("github", "GET", `${REPO}/labels`, () => ({ body: [...model.labels].map((name) => ({ name })) }));
  fake.respond("github", "POST", `${REPO}/labels`, (r) => {
    const { name } = r.body as { name: string };
    if (model.labels.has(name)) return { status: 422, body: { message: "already_exists" } };
    model.labels.add(name);
    return { status: 201, body: { name } };
  });
  fake.respond("github", "GET", `${REPO}/issues`, () => ({
    body: issues.map((i) => ({ ...i, labels: i.labels.map((name) => ({ name })), pull_request: i.pull_request ? { url: "x" } : undefined })),
  }));
  for (const issue of issues) {
    fake.respond("github", "GET", `${REPO}/issues/${issue.number}/comments`, { body: issue.comments ?? [] });
  }
  fake.respond("github", "POST", `${REPO}/issues`, (r) => {
    model.created.push(r.body as (typeof model.created)[number]);
    const number = ++next;
    fake.respond("github", "POST", `${REPO}/issues/${number}/comments`, (c) => {
      model.comments.push((c.body as { body: string }).body);
      return { status: 201, body: {} };
    });
    fake.respond("github", "PATCH", `${REPO}/issues/${number}`, () => {
      model.closed.push(number);
      return { body: {} };
    });
    return { status: 201, body: { number } };
  });
  fake.respond("github", "GET", `${REPO}/dependabot/alerts`, {
    body: alerts.map((a) => ({
      html_url: `https://github.com/owner/repo/security/dependabot/${a.ghsa}`,
      security_advisory: { ghsa_id: a.ghsa, summary: `Problem ${a.ghsa}`, severity: a.severity },
      security_vulnerability: { package: { name: "next" }, first_patched_version: { identifier: "16.2.0" } },
    })),
  });
  return model;
}

/** Sentry: unresolved issues, some first seen in the release in production. */
function fakeSentry(issues: { id: string; title: string; lastSeen: string; release?: string }[] = []) {
  fake.respond("sentry", "GET", SENTRY_ISSUES, (r) => {
    const release = /firstRelease:(\S+)/.exec(r.query.query ?? "")?.[1];
    return {
      body: issues
        .filter((i) => !release || i.release === release)
        .map((i) => ({ id: i.id, title: i.title, lastSeen: i.lastSeen, permalink: `https://sentry.io/issues/${i.id}`, culprit: "app/page.tsx", count: "3" })),
    };
  });
}

function setup(config: Partial<PollerConfig> = {}) {
  const github = makeGitHubRepo();
  const dir = mkdtempSync(join(tmpdir(), "poller-"));
  const stateDir = join(dir, "state");
  writeDeployState(stateDir, { last_good_deploy_id: "d1", last_good_sha: GOOD_SHA, mode: "auto", last_judged_sha: GOOD_SHA });

  const configFile = join(dir, "poller.json");
  const base = JSON.parse(readFileSync(join(ROOT, "autonomy/poller.json"), "utf8")) as PollerConfig;
  writeFileSync(
    configFile,
    JSON.stringify({
      ...base,
      requestsSince: "2026-06-01T00:00:00Z",
      // The Gates fail while $GATES_FAIL is set.
      gates: { setup: [], command: ["sh", "-c", 'echo "e2e: 1 failed"; test -z "$GATES_FAIL"'], timeoutMinutes: 1 },
      lockPollSeconds: 0.05,
      ...config,
    } satisfies PollerConfig),
  );
  const runnerConfig = join(dir, "runner.json");
  writeFileSync(
    runnerConfig,
    JSON.stringify({ usageGate: false, usageLimit: 0.9, pingModel: "haiku", timeoutMinutes: 1, maxTurns: 5, stopGraceSeconds: 1, killGraceSeconds: 1, lockPollSeconds: 0.1, setup: [] }),
  );
  const claude = scriptClaude([[{ emit: result({ text: "Done." }) }]]);
  let gatesFail = false;
  let runnerBroken = false;

  return {
    github,
    stateDir,
    claude,
    failGates: (fail = true) => (gatesFail = fail),
    /** The runner dies before it logs anything (its config is missing). */
    breakRunner: () => (runnerBroken = true),
    /** The prompts of the runs started, in order. */
    prompts: () => claude.invocations().map((call) => call.args[call.args.indexOf("-p") + 1]),
    runLog: () => {
      const file = join(stateDir, "runs.jsonl");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    },
    state: () => JSON.parse(readFileSync(join(stateDir, "poller-state.json"), "utf8")) as { items: Record<string, { attempts: number; parkedAt: string | null; stuckIssue: number | null }> },
    editState(change: (state: { items: Record<string, Record<string, unknown>> }) => void) {
      const file = join(stateDir, "poller-state.json");
      const state = JSON.parse(readFileSync(file, "utf8"));
      change(state);
      writeFileSync(file, JSON.stringify(state));
    },
    poll() {
      const child = spawn(process.execPath, [POLLER], {
        env: {
          ...process.env,
          ...fake.env,
          ...claude.env,
          AUTONOMY_REPO: github.repo,
          AUTONOMY_STATE_DIR: stateDir,
          AUTONOMY_POLLER_CONFIG: configFile,
          AUTONOMY_CONFIG: runnerBroken ? join(dir, "missing.json") : runnerConfig,
          ...(gatesFail ? { GATES_FAIL: "1" } : {}),
        },
      });
      let output = "";
      child.stdout.on("data", (c) => (output += c));
      child.stderr.on("data", (c) => (output += c));
      return new Promise<{ code: number | null; output: string }>((r) => child.on("close", (code) => r({ code, output })));
    },
  };
}

test("signals start in priority order, at most 2 per poll and 4 a day", async () => {
  const s = setup();
  fakeGitHub({ labels: [], alerts: [{ ghsa: "GHSA-high", severity: "high" }, { ghsa: "GHSA-low", severity: "low" }] });
  fakeSentry([
    { id: "1", title: "Old error", lastSeen: LONG_AGO },
    { id: "2", title: "New error", lastSeen: LONG_AGO, release: GOOD_SHA },
  ]);
  s.failGates();

  const first = await s.poll();
  assert.equal(first.code, 0, first.output);
  assert.equal(s.prompts().length, 2);
  assert.match(s.prompts()[0], /^Fix one Failure signal \(rank 2, sentry-current-release\): Sentry: New error/);
  assert.match(s.prompts()[1], /^Fix one Failure signal \(rank 3, main-gates\)/);
  assert.match(s.prompts()[1], /e2e: 1 failed/);

  // The Sentry issue has had no events since its run; the Gates still fail.
  await s.poll();
  assert.equal(s.prompts().length, 4);
  assert.match(s.prompts()[2], /rank 3, main-gates.*\n[\s\S]*attempt 2 of 3/);
  assert.match(s.prompts()[3], /^Fix one Failure signal \(rank 4, advisory-high\)/);

  // 4 runs today: the rest wait.
  const third = await s.poll();
  assert.equal(s.prompts().length, 4);
  assert.match(third.output, /cap reached/);
  assert.deepEqual(
    s.runLog().map((r) => r.loop),
    ["fix", "fix", "fix", "fix"],
  );
});

test("production broken runs even past the cap", async () => {
  const s = setup();
  fakeGitHub();
  fakeSentry([{ id: "1", title: "Old error", lastSeen: LONG_AGO }]);
  writeDeployState(s.stateDir, { last_good_deploy_id: "d1", last_good_sha: GOOD_SHA, mode: "locked", last_judged_sha: "b".repeat(40) });
  raiseSignal(s.stateDir, { id: "pb", priority: 1, kind: "production-broken", sha: "b".repeat(40), summary: "Production was broken by bbbbbbb", details: "smoke checks failed" });
  for (let i = 0; i < 4; i++) {
    appendFileSync(join(s.stateDir, "runs.jsonl"), JSON.stringify({ loop: "fix", item: `x${i}`, outcome: "completed", start: new Date().toISOString() }) + "\n");
  }

  await s.poll();

  assert.equal(s.prompts().length, 1);
  assert.match(s.prompts()[0], /^Fix one Failure signal \(rank 1, production-broken\): Production was broken by bbbbbbb/);
});

test("a failed build from the deploy watcher is a rank 3 signal with its log; an older commit's isn't", async () => {
  const s = setup();
  fakeGitHub();
  fakeSentry();
  const sha = "c".repeat(40);
  raiseSignal(s.stateDir, { id: "old", priority: 3, kind: "netlify-build-failed", sha: "d".repeat(40), summary: "old build", details: "old log" });
  raiseSignal(s.stateDir, { id: "new", priority: 3, kind: "netlify-build-failed", sha, summary: "The Netlify build of ccccccc failed", details: "Build log:\nType error" });
  writeDeployState(s.stateDir, { last_good_deploy_id: "d1", last_good_sha: GOOD_SHA, mode: "auto", last_judged_sha: sha });

  await s.poll();

  assert.equal(s.prompts().length, 1);
  assert.match(s.prompts()[0], /rank 3, netlify-build-failed\): The Netlify build of ccccccc failed[\s\S]*Type error/);

  // A newer commit built and was judged: the failure has cleared.
  writeDeployState(s.stateDir, { last_good_deploy_id: "d2", last_good_sha: "e".repeat(40), mode: "auto", last_judged_sha: "e".repeat(40) });
  await s.poll();
  assert.equal(s.prompts().length, 1);
  assert.equal(s.state().items["deploy:netlify-build-failed"], undefined);
});

test("a signal still failing after 3 runs is parked with a stuck issue, and comes back when related code changes", async () => {
  const s = setup();
  const gh = fakeGitHub();
  fakeSentry();
  s.failGates();

  for (let i = 0; i < 3; i++) await s.poll();
  assert.equal(s.prompts().length, 3);

  await s.poll();
  assert.equal(s.prompts().length, 3, "parked: no fourth run");
  assert.equal(gh.created.length, 1);
  assert.deepEqual(gh.created[0].labels, ["autonomy:stuck"]);
  assert.match(gh.created[0].title, /^Stuck: main \([0-9a-f]{7}\) fails its Gates/);
  assert.match(gh.created[0].body, /^🤖 \*\*3 Fix runs didn't clear/);
  assert.ok(gh.created[0].body.includes(AGENT_MARKER));
  assert.ok(s.state().items["gates:main"].parkedAt);

  await s.poll();
  assert.equal(s.prompts().length, 3, "still parked");
  assert.equal(gh.created.length, 1, "no second stuck issue");

  s.github.push("a change on main\n");
  await s.poll();
  assert.equal(s.prompts().length, 4, "back after related code changed");
  assert.match(s.prompts()[3], /attempt 1 of 3/);
  assert.deepEqual(gh.closed, [101]);
  assert.match(gh.comments[0], /^🤖 Trying again: related code changed \(README\.md\)/);
});

test("a parked signal comes back after a week, and a cleared one is forgotten and its stuck issue closed", async () => {
  const s = setup({ fixRunsPerDay: 10 });
  const gh = fakeGitHub();
  fakeSentry([{ id: "7", title: "Flaky error", lastSeen: new Date(Date.now() + 60 * 60_000).toISOString() }]);

  // Seen again after every run (lastSeen is in the future), so it fails 3 times and is parked.
  for (let i = 0; i < 4; i++) await s.poll();
  assert.equal(s.prompts().length, 3);
  assert.equal(gh.created.length, 1);

  // A change to unrelated code doesn't bring it back.
  s.github.push("docs only\n");
  await s.poll();
  assert.equal(s.prompts().length, 3);

  s.editState((state) => (state.items["sentry:7"].parkedAt = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString()));
  await s.poll();
  assert.equal(s.prompts().length, 4, "back after a week");
  assert.match(gh.comments[0], /parked for 7 days/);

  // Parked again, then resolved in Sentry: cleared.
  for (let i = 0; i < 3; i++) await s.poll();
  assert.equal(gh.created.length, 2);
  fakeSentry([]);
  await s.poll();
  assert.equal(s.state().items["sentry:7"], undefined);
  assert.deepEqual(gh.closed, [101, 102]);
  assert.match(gh.comments.at(-1)!, /has cleared/);
});

test("a collector that fails doesn't clear its signals", async () => {
  const s = setup();
  fakeGitHub();
  fakeSentry([{ id: "7", title: "Error", lastSeen: LONG_AGO }]);
  await s.poll();
  assert.equal(s.state().items["sentry:7"].attempts, 1);

  fake.respond("sentry", "GET", SENTRY_ISSUES, { status: 500, body: "down" });
  const { code, output } = await s.poll();
  assert.equal(code, 1);
  assert.match(output, /couldn't collect sentry signals/);
  assert.equal(s.state().items["sentry:7"].attempts, 1);
});

test("owner comments on open Asks and Ideas, and Requests, start follow-up runs; marked comments and agent issues don't", async () => {
  const s = setup({ fixRunsPerPoll: 10, fixRunsPerDay: 10 });
  const at = (day: number) => `2026-07-${String(day).padStart(2, "0")}T10:00:00Z`;
  fakeGitHub({
    issues: [
      { number: 10, title: "Ask: add a service", body: marked("May I?"), created_at: at(1), labels: ["autonomy:ask"], comments: [{ body: "Yes, go ahead", created_at: at(2) }] },
      { number: 11, title: "Ask: answered", body: marked("May I?"), created_at: at(1), labels: ["autonomy:ask"], comments: [{ body: "Yes", created_at: at(2) }, { body: marked("Thanks, done"), created_at: at(3) }] },
      { number: 12, title: "Idea: dark mode", body: marked("Idea"), created_at: at(1), labels: ["autonomy:idea"], comments: [{ body: marked("Updated"), created_at: at(2) }, { body: "Only on the share page", created_at: at(4) }] },
      { number: 13, title: "Make the share button bigger", body: "Please", created_at: at(5), labels: [] },
      { number: 14, title: "An agent issue", body: marked("Something"), created_at: at(5), labels: [] },
      { number: 15, title: "A Bootstrap ticket", body: "Old", created_at: "2026-05-01T00:00:00Z", labels: ["ready-for-agent"] },
      { number: 16, title: "A PR", body: "Change", created_at: at(5), labels: [], pull_request: true },
      { number: 17, title: "A stuck issue", body: marked("Stuck"), created_at: at(5), labels: ["autonomy:stuck"], comments: [{ body: "Hm", created_at: at(6) }] },
    ],
  });
  fakeSentry();

  await s.poll();

  const prompts = s.prompts();
  assert.equal(prompts.length, 3, prompts.join("\n---\n"));
  assert.match(prompts[0], /^Follow up on issue #10 \(an Ask\)[\s\S]*Yes, go ahead/);
  assert.match(prompts[1], /^Follow up on issue #12 \(an Idea\)[\s\S]*Only on the share page/);
  assert.match(prompts[2], /^Follow up on the owner's Request, issue #13[\s\S]*Please/);

  // Nothing new from the owner: no runs.
  await s.poll();
  assert.equal(s.prompts().length, 3);
});

test("follow-ups read every page of comments", async () => {
  const s = setup();
  const comments = Array.from({ length: 150 }, (_, n) => ({
    body: n === 149 ? "One more thing" : n % 2 ? marked(`Reply ${n}`) : `Comment ${n}`,
    created_at: new Date(Date.UTC(2026, 6, 1, 0, n)).toISOString(),
  }));
  fakeGitHub({ issues: [{ number: 20, title: "Ask: long thread", body: marked("May I?"), created_at: "2026-07-01T00:00:00Z", labels: ["autonomy:ask"] }] });
  fake.respond("github", "GET", `${REPO}/issues/20/comments`, (r) => {
    const page = Number(r.query.page ?? 1);
    const size = Number(r.query.per_page ?? 30);
    return { body: comments.slice((page - 1) * size, page * size) };
  });
  fakeSentry();

  await s.poll();

  assert.equal(s.prompts().length, 1);
  assert.match(s.prompts()[0], /One more thing/);
});

test("a runner that dies without logging counts as a failed attempt, not as an older run's outcome", async () => {
  const s = setup();
  fakeGitHub();
  fakeSentry([{ id: "7", title: "Error", lastSeen: LONG_AGO }]);
  s.failGates();
  // An old run of the same item, outside the day's cap, that was skipped for usage.
  appendFileSync(join(s.stateDir, "runs.jsonl"), JSON.stringify({ loop: "fix", item: "signal-gates-main", outcome: "skipped-usage", start: LONG_AGO }) + "\n");
  s.breakRunner();

  await s.poll();

  assert.equal(s.state().items["gates:main"].attempts, 1);
  assert.equal(s.state().items["sentry:7"].attempts, 1, "the poll carried on");
});

test("the autonomy labels are created once", async () => {
  const s = setup();
  const gh = fakeGitHub({ labels: ["autonomy:ask", "bug"] });
  fakeSentry();

  await s.poll();
  const created = () => fake.requests("github").filter((r) => r.method === "POST" && r.path.endsWith("/labels")).map((r) => (r.body as { name: string }).name);
  assert.deepEqual(created(), ["autonomy:report", "autonomy:idea", "autonomy:stuck", "autonomy:vetoed"]);
  assert.deepEqual([...gh.labels].filter((l) => l.startsWith("autonomy:")).sort(), ["autonomy:ask", "autonomy:idea", "autonomy:report", "autonomy:stuck", "autonomy:vetoed"]);

  await s.poll();
  assert.equal(created().length, 4);
});

test("the Gates aren't re-run on a main commit the Gate runner already verified", async () => {
  const s = setup();
  fakeGitHub();
  fakeSentry();
  s.failGates();
  appendFileSync(join(s.github.repo, ".git", "autonomy-verified"), `${s.github.mainSha()}\n`);

  const { output } = await s.poll();

  assert.doesNotMatch(output, /running the Gates/);
  assert.equal(s.prompts().length, 0);
});

test("the poller's timer and service pass systemd-analyze verify", () => {
  const dir = mkdtempSync(join(tmpdir(), "units-"));
  for (const unit of ["autonomy-poll.service", "autonomy-poll.timer"]) copyFileSync(join(ROOT, "machinery/systemd", unit), join(dir, unit));
  const verify = spawnSync("systemd-analyze", ["--user", "verify", join(dir, "autonomy-poll.service"), join(dir, "autonomy-poll.timer")], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stderr, "");
});
