/**
 * The Weekly report, as a process against fake GoatCounter, Search Console,
 * Sentry, Netlify and GitHub, a state directory with the run log, signals and
 * transcripts, a local stand-in for the GitHub repo, and the stub claude for
 * the summary.
 */
process.env.TZ = "UTC";

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFakeServices, type FakeServices, type RecordedRequest } from "./fake-services.ts";
import { makeGitHubRepo } from "./github-repo.ts";
import { result, scriptClaude, type Step } from "./stub-claude/index.ts";
import { AGENT_MARKER } from "../github/marker.ts";
import { IDEA_ACTED_MARKER, IDEA_CHANGED_MARKER } from "../improve/queue.ts";
import { reportWeek } from "../report/week.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const REPORT = join(ROOT, "machinery/report.ts");
const REPO = "/repos/owner/repo";
const SITE = "fake-site";
const SENTRY_ISSUES = "/api/0/projects/org/proj/issues/";
const DAY = 86_400_000;

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

const marked = (text: string) => `🤖 ${text}\n\n${AGENT_MARKER}`;
const week = reportWeek(new Date());
/** A time `days` after the start of the reported week (negative: before it). */
const at = (days: number) => new Date(week.start.getTime() + days * DAY).toISOString();
const day = (iso: string) => iso.slice(0, 10);
const runId = (loop: string, iso: string) => `${loop}-${iso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-1`;

const REGISTRY_BEFORE = `export const ANALYTICS_EVENTS = {
  shareUrlClicked: "Share URL clicked",
  folderCreated: "Folder created",
  themeToggled: "Theme toggled",
} as const;

export const ANALYTICS_PATHS = [
  "/",
  "/s/:v2",
  "/s/:legacy",
] as const;
`;
const REGISTRY_AFTER = `export const ANALYTICS_EVENTS = {
  shareUrlClicked: "Share link clicked",
  folderCreated: "Folder created",
  urlMoved: "URL moved",
} as const;

export const ANALYTICS_PATHS = [
  "/",
  "/s/:v2",
  "/s/:v3",
] as const;
`;

interface Options {
  runs?: Step[][];
  report?: Record<string, unknown>;
}

function setup({ runs = [[{ emit: result({ text: "Visitors grew 26%.\nOne Design change shipped.\nOne Ask waits for you." }) }]], report = {} }: Options = {}) {
  const github = makeGitHubRepo();
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  const stateDir = join(dir, "state");
  mkdirSync(join(stateDir, "runs"), { recursive: true });
  const write = (name: string, value: unknown) => {
    writeFileSync(join(dir, name), JSON.stringify(value));
    return join(dir, name);
  };
  const runnerConfig = write("runner.json", { usageGate: false, usageLimit: 0.9, pingModel: "haiku", timeoutMinutes: 1, maxTurns: 5, stopGraceSeconds: 1, killGraceSeconds: 1, lockPollSeconds: 0.1, setup: [] });
  const reportConfig = write("report.json", { tokenExpiry: { "setup-token": null, netlify: null }, renewalAskDays: 30, ...report });
  const improveConfig = write("improve.json", { vetoWindowDays: 6, seo: { searchConsoleSite: "sc-domain:example.test" } });
  const claude = scriptClaude(runs);
  const append = (file: string, lines: unknown[]) => writeFileSync(join(stateDir, file), lines.map((l) => JSON.stringify(l) + "\n").join(""), { flag: "a" });

  return {
    github,
    stateDir,
    append,
    transcript(id: string, events: unknown[]) {
      writeFileSync(join(stateDir, "runs", `${id}.jsonl`), events.map((e) => JSON.stringify(e) + "\n").join(""));
    },
    /** Commit the registry on main with a given commit date, as a merge would. */
    commitRegistry(content: string, date: string) {
      const file = join(github.repo, "app/lib/analytics.ts");
      mkdirSync(join(github.repo, "app/lib"), { recursive: true });
      writeFileSync(file, content);
      const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      execFileSync("git", ["add", "-A"], { cwd: github.repo, env });
      execFileSync("git", ["commit", "-q", "-m", `registry at ${date}`], { cwd: github.repo, env });
      execFileSync("git", ["push", "-q", "origin", "main"], { cwd: github.repo, env });
      return execFileSync("git", ["rev-parse", "HEAD"], { cwd: github.repo, encoding: "utf8" }).trim();
    },
    markVerified(sha: string) {
      writeFileSync(join(github.repo, ".git", "autonomy-verified"), `${sha}\n`);
    },
    prompts: () => claude.invocations().map((call) => call.args[call.args.indexOf("-p") + 1]),
    runLog: () => readFileSync(join(stateDir, "runs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    run(extraEnv: Record<string, string> = {}) {
      const child = spawn(process.execPath, [REPORT], {
        env: {
          ...process.env,
          ...fake.env,
          ...claude.env,
          TZ: "UTC",
          AUTONOMY_REPO: github.repo,
          AUTONOMY_STATE_DIR: stateDir,
          AUTONOMY_CONFIG: runnerConfig,
          AUTONOMY_REPORT_CONFIG: reportConfig,
          AUTONOMY_IMPROVE_CONFIG: improveConfig,
          SENTRY_ORG: "org",
          SENTRY_PROJECT: "proj",
          NETLIFY_SITE_ID: SITE,
          ...extraEnv,
        },
      });
      let output = "";
      child.stdout.on("data", (c) => (output += c));
      child.stderr.on("data", (c) => (output += c));
      return new Promise<{ code: number | null; output: string }>((r) => child.on("close", (code) => r({ code, output })));
    },
  };
}

/** GoatCounter's /stats/hits for each week, keyed by the week's start date. */
function fakeGoatCounter(weeks: Record<string, { path: string; count: number; event?: boolean }[]>) {
  fake.respond("goatcounter", "GET", "/api/v0/stats/hits", (r) => ({
    body: { hits: (weeks[r.query.start] ?? []).map((h) => ({ path: h.path, event: h.event ?? false, count: h.count, title: h.path })), more: false },
  }));
}

/** Search Console rows by date: `perDay(date)` gives that day's clicks and impressions. */
function fakeSearchConsole(perDay: (date: string) => { clicks: number; impressions: number }) {
  fake.respond("search-console", "POST", `/webmasters/v3/sites/${encodeURIComponent("sc-domain:example.test")}/searchAnalytics/query`, (r) => {
    const { startDate, endDate } = r.body as { startDate: string; endDate: string };
    const rows = [];
    for (let t = Date.parse(startDate); t <= Date.parse(endDate); t += DAY) {
      const date = new Date(t).toISOString().slice(0, 10);
      rows.push({ keys: [date], ...perDay(date), ctr: 0, position: 1 });
    }
    return { body: { rows } };
  });
}

interface FakeIssue {
  number: number;
  title: string;
  body: string;
  created_at: string;
  closed_at?: string | null;
  labels: string[];
  comments?: { body: string; created_at: string }[];
  events?: { event: string; label?: { name: string }; created_at: string }[];
}

interface FakePull {
  number: number;
  title: string;
  head: string;
  merged_at: string | null;
  closed_at: string;
  labels?: string[];
  body?: string;
  files?: { filename: string; status: string }[];
}

function fakeGitHub({ issues = [] as FakeIssue[], pulls = [] as FakePull[] } = {}) {
  fake.respond("github", "GET", `${REPO}/issues`, (r) => ({
    body: issues
      .filter((i) => !r.query.labels || i.labels.includes(r.query.labels))
      .filter((i) => r.query.state === "all" || (r.query.state ?? "open") === (i.closed_at ? "closed" : "open"))
      .map((i) => ({ ...i, state: i.closed_at ? "closed" : "open", node_id: `I_${i.number}`, html_url: `https://github.com/owner/repo/issues/${i.number}`, labels: i.labels.map((name) => ({ name })) })),
  }));
  for (const issue of issues) {
    fake.respond("github", "GET", `${REPO}/issues/${issue.number}/comments`, { body: issue.comments ?? [] });
    fake.respond("github", "GET", `${REPO}/issues/${issue.number}/events`, { body: issue.events ?? [] });
    fake.respond("github", "PATCH", `${REPO}/issues/${issue.number}`, { body: { number: issue.number } });
  }
  fake.respond("github", "GET", `${REPO}/pulls`, () => ({
    body: [...pulls]
      .sort((a, b) => b.closed_at.localeCompare(a.closed_at))
      .map((p) => ({
        number: p.number,
        title: p.title,
        body: p.body ?? "",
        state: "closed",
        merged_at: p.merged_at,
        closed_at: p.closed_at,
        updated_at: p.closed_at,
        html_url: `https://github.com/owner/repo/pull/${p.number}`,
        head: { ref: p.head },
        base: { sha: `base${p.number}` },
        merge_commit_sha: `merge${p.number}`,
        labels: (p.labels ?? []).map((name) => ({ name })),
      })),
  }));
  for (const pull of pulls) {
    fake.respond("github", "GET", `${REPO}/pulls/${pull.number}/files`, { body: pull.files ?? [] });
    fake.respond("github", "GET", `${REPO}/issues/${pull.number}/comments`, { body: [] });
  }
  fake.respond("github", "POST", `${REPO}/issues`, (r) => ({
    status: 201,
    body: { number: 150, node_id: "I_150", html_url: "https://github.com/owner/repo/issues/150", title: (r.body as { title: string }).title },
  }));
  fake.respond("github", "PATCH", `${REPO}/issues/150`, { body: { number: 150 } });
  fake.respond("github", "POST", "/graphql", { body: { data: {} } });
}

const created = () => fake.requests("github").filter((r) => r.method === "POST" && r.path === `${REPO}/issues`);
const graphql = () => fake.requests("github").filter((r) => r.path === "/graphql").map((r) => r.body as { query: string; variables: Record<string, string> });
const patches = (n: number) => fake.requests("github").filter((r) => r.method === "PATCH" && r.path === `${REPO}/issues/${n}`).map((r) => r.body as Record<string, unknown>);
const reportBody = () => {
  const [post] = created().filter((r) => (r.body as { title: string }).title.startsWith("Weekly report"));
  assert.ok(post, "a Weekly report was opened");
  return (post.body as { body: string }).body;
};
/** One section of the report, by its heading's text. */
function section(body: string, heading: string): string {
  const start = body.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `section ${heading}`);
  const next = body.indexOf("\n## ", start + 3);
  return body.slice(start, next < 0 ? undefined : next);
}

function fakeEverythingElse() {
  fakeGoatCounter({});
  fakeSearchConsole(() => ({ clicks: 0, impressions: 0 }));
  fake.respond("sentry", "GET", SENTRY_ISSUES, { body: [] });
  fake.respond("netlify", "GET", `/sites/${SITE}/deploys`, { body: [] });
}

test("the report gathers every section, opens the week's issue, pins it, and closes and unpins last week's", async () => {
  const s = setup();
  const lastWeek = day(at(-7));
  fakeGoatCounter({
    [day(at(0))]: [
      { path: "/", count: 40 },
      { path: "/s/:v2", count: 10 },
      { path: "/s/:legacy", count: 3 },
      { path: "/s/:invalid", count: 1 },
      { path: "/s/:v2/og", count: 25 },
      { path: "Share URL copied", count: 7, event: true },
      { path: "Folder created", count: 5, event: true },
    ],
    [lastWeek]: [
      { path: "/", count: 30 },
      { path: "/s/:v2", count: 8 },
      { path: "/s/:legacy", count: 5 },
      { path: "/s/:v2/og", count: 20 },
      { path: "Folder created", count: 2, event: true },
    ],
    [day(at(-14))]: [{ path: "/", count: 20 }],
    [day(at(-21))]: [{ path: "/", count: 18 }],
    [day(at(-28))]: [{ path: "/", count: 15 }],
  });
  fakeSearchConsole((date) => (date >= day(at(0)) ? { clicks: 2, impressions: 50 } : date >= lastWeek ? { clicks: 1, impressions: 40 } : { clicks: 0, impressions: 10 }));
  fake.respond("sentry", "GET", SENTRY_ISSUES, (r: RecordedRequest) => ({
    body: r.query.query.includes("firstSeen")
      ? [{ shortId: "JS-1", title: "TypeError: x is undefined", permalink: "https://sentry.example/1", count: "12", firstSeen: at(2) }]
      : r.query.query.includes("is:resolved")
        ? [{ shortId: "JS-0", title: "Old crash", permalink: "https://sentry.example/0", count: "3" }]
        : [{ shortId: "JS-1" }, { shortId: "JS-7" }],
  }));
  fake.respond("netlify", "GET", `/sites/${SITE}/deploys`, {
    body: [
      { id: "d1", context: "production", state: "ready", created_at: at(1), commit_ref: "aaa1111" },
      { id: "d2", context: "production", state: "error", created_at: at(2), commit_ref: "bbb2222" },
      { id: "d3", context: "deploy-preview", state: "ready", created_at: at(2), commit_ref: "ccc3333" },
      { id: "d0", context: "production", state: "ready", created_at: at(-3), commit_ref: "old0000" },
    ],
  });
  s.append("runs.jsonl", [
    { loop: "fix", item: "a", outcome: "completed", pr: null, start: at(1), durationSeconds: 600, peakUsage: { fiveHour: 0.31, sevenDay: 0.2 }, note: "" },
    { loop: "fix", item: "b", outcome: "completed", pr: null, start: at(2), durationSeconds: 600, peakUsage: { fiveHour: 0.72, sevenDay: 0.25 }, note: "" },
    { loop: "fix", item: "c", outcome: "failed", pr: null, start: at(3), durationSeconds: 600, peakUsage: null, note: "" },
    { loop: "improve", item: "open-1", outcome: "completed", pr: null, start: at(6), durationSeconds: 900, peakUsage: { fiveHour: 0.5, sevenDay: 0.41 }, note: "" },
    { loop: "fix", item: "d", outcome: "failed", pr: null, start: at(-10), durationSeconds: 600, peakUsage: { fiveHour: 0.95, sevenDay: 0.9 }, note: "" },
    { loop: "fix", item: "e", outcome: "completed", pr: null, start: at(-10), durationSeconds: 600, peakUsage: null, note: "" },
  ]);
  s.append("signals.jsonl", [
    { id: "pb1", priority: 1, kind: "production-broken", summary: "Production was broken by bbb2222 and rolled back to aaa1111", details: "smoke", createdAt: at(2) },
    { id: "pb0", priority: 1, kind: "production-broken", summary: "old rollback", details: "smoke", createdAt: at(-20) },
  ]);
  const failing = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "g", name: "Bash", input: { command: "scripts/gates.sh" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "g", is_error: true, content: "== Gate: lint ==\nwarning" }] } },
  ];
  s.transcript(runId("fix", at(1)), failing);
  s.transcript(runId("improve", at(-12)), failing);
  s.transcript(runId("fix", at(-5)), [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "p", name: "Bash", input: { command: "scripts/gates.sh" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "p", is_error: false, content: "All Gates passed." }] } },
  ]);
  s.commitRegistry(REGISTRY_BEFORE, at(-2));
  const head = s.commitRegistry(REGISTRY_AFTER, at(3));
  s.markVerified(head);
  const ideaBody = (check: string) => marked(`**Hypothesis:** h\n**Metric:** weekly visitors to /guides **Check date:** ${check}\n**Score:** 2.00`);
  fakeGitHub({
    pulls: [
      { number: 101, title: "Fix the crash on empty URLs", head: "autonomy/fix-sentry-1", merged_at: at(1), closed_at: at(1), body: marked("x") },
      { number: 102, title: "Upgrade Dexie", head: "autonomy/improve-open-1-1", merged_at: at(2), closed_at: at(2), body: marked("x") },
      {
        number: 103,
        title: "Roomier share cards",
        head: "autonomy/improve-open-2-1",
        labels: ["design-change"],
        merged_at: at(3),
        closed_at: at(3),
        body: marked("x"),
        files: [
          { filename: "e2e/__snapshots__/corpus.spec.ts/v2-basic.png", status: "modified" },
          { filename: "e2e/__snapshots__/corpus.spec.ts/v2-new.png", status: "added" },
          { filename: "app/page.tsx", status: "modified" },
        ],
      },
      { number: 104, title: "Retro: cite run ids", head: "autonomy/retro-cite", merged_at: at(4), closed_at: at(4), body: marked("x"), files: [{ filename: "docs/autonomy/retro.md", status: "modified" }] },
      { number: 105, title: "Owner tweak", head: "owner-branch", merged_at: at(5), closed_at: at(5), files: [{ filename: "CLAUDE.md", status: "modified" }] },
      { number: 106, title: "Bump everything", head: "autonomy/improve-open-3-1", merged_at: null, closed_at: at(4), body: marked("x") },
      { number: 99, title: "Last week's merge", head: "autonomy/fix-old", merged_at: at(-3), closed_at: at(-3), body: marked("x") },
    ],
    issues: [
      { number: 110, title: "Idea: URL guides", body: ideaBody(day(at(40))), created_at: at(2), labels: ["autonomy:idea"] },
      {
        number: 114,
        title: "Idea: a changelog page",
        body: ideaBody(day(at(40))),
        created_at: at(1),
        labels: ["autonomy:idea"],
        comments: [{ body: marked(`Changed after the owner's comment. ${IDEA_CHANGED_MARKER}`), created_at: at(3) }],
      },
      {
        number: 111,
        title: "Idea: copy button",
        body: ideaBody(day(at(10))),
        created_at: at(-20),
        labels: ["autonomy:idea"],
        comments: [{ body: marked(`Built in #102. ${IDEA_ACTED_MARKER}`), created_at: at(2) }],
      },
      {
        number: 112,
        title: "Idea: dark mode",
        body: ideaBody(day(at(40))),
        created_at: at(-5),
        labels: ["autonomy:idea", "autonomy:vetoed"],
        events: [{ event: "labeled", label: { name: "autonomy:vetoed" }, created_at: at(1) }],
      },
      { number: 113, title: "Idea: share counts", body: ideaBody(day(at(40))), created_at: at(-25), closed_at: at(-15), labels: ["autonomy:idea"] },
      { number: 120, title: "Ask: turn on Dependabot alerts", body: marked("please"), created_at: at(-3), labels: ["autonomy:ask"] },
      { number: 130, title: "Stuck: flaky e2e test", body: marked("stuck"), created_at: at(4), labels: ["autonomy:stuck"] },
      { number: 131, title: "Stuck: old one", body: marked("stuck"), created_at: at(-20), closed_at: at(-15), labels: ["autonomy:stuck"] },
      { number: 140, title: `Weekly report ${reportWeek(new Date(week.start.getTime() - DAY)).label}`, body: marked("last week"), created_at: at(-1), labels: ["autonomy:report"] },
    ],
  });

  const { code, output } = await s.run();
  assert.equal(code, 0, output);

  const [post] = created();
  const { title, labels } = post.body as { title: string; labels: string[] };
  assert.equal(title, `Weekly report ${week.label}`);
  assert.match(week.label, /^\d{4}-W\d{2}$/);
  assert.deepEqual(labels, ["autonomy:report"]);
  const body = reportBody();
  assert.ok(body.startsWith("🤖") && body.includes(AGENT_MARKER), "marked as the system's");

  const order = ["North Star", "Summary", "Shipped", "Production health", "Usage", "Learned", "New Ideas", "Ideas acted on", "Open Asks", "Stuck signals", "Event registry changes", "Claude usage"].map((h) => body.indexOf(`## ${h}`));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), `section order: ${order}`);

  // 1. North Star: visitors to pages (no events, no OG images), with the weeks before; Search Console.
  const northStar = section(body, "North Star");
  assert.match(northStar, /\*\*54\*\* weekly visitors/);
  assert.match(northStar, /\+26%/, "54 against 43 last week");
  for (const n of ["15", "18", "20", "43", "54"]) assert.match(northStar, new RegExp(`\\| ${n} \\|`), `weekly trend has ${n}`);
  assert.match(northStar, /\| 14 \| 350 \|/, "this week's clicks and impressions");
  assert.match(northStar, /\| 7 \| 280 \|/, "last week's");

  // 2. Summary from the Claude run, which saw the draft.
  assert.match(section(body, "Summary"), /Visitors grew 26%\.\nOne Design change shipped\.\nOne Ask waits for you\./);
  assert.match(s.prompts()[0], /## North Star/);

  // 3. Shipped, grouped, with before and after images for the Design change.
  const shipped = section(body, "Shipped");
  assert.match(shipped, /### Fix[\s\S]*#101 Fix the crash on empty URLs/);
  assert.match(shipped, /### Improve[\s\S]*#102 Upgrade Dexie/);
  assert.match(shipped, /### Design change[\s\S]*#103 Roomier share cards/);
  assert.ok(shipped.includes("https://github.com/owner/repo/raw/base103/e2e/__snapshots__/corpus.spec.ts/v2-basic.png"), "before image");
  assert.ok(shipped.includes("https://github.com/owner/repo/raw/merge103/e2e/__snapshots__/corpus.spec.ts/v2-basic.png"), "after image");
  assert.ok(!shipped.includes("raw/base103/e2e/__snapshots__/corpus.spec.ts/v2-new.png"), "an added image has no before");
  assert.match(shipped, /#104 Retro: cite run ids/);
  assert.match(shipped, /#105 Owner tweak/);
  assert.doesNotMatch(shipped, /#106|#99/);

  // 4. Production health.
  const health = section(body, "Production health");
  assert.match(health, /2 production deploys: 1 ready, 1 failed/);
  assert.match(health, /Production was broken by bbb2222 and rolled back to aaa1111/);
  assert.doesNotMatch(health, /old rollback/);
  assert.match(health, /JS-1.*TypeError: x is undefined/);
  assert.match(health, /JS-0.*Old crash/);
  assert.match(health, /2 unresolved/);
  assert.ok(health.includes(head.slice(0, 7)) && /verified/.test(health), "Gate status on main");

  // 5. Usage against last week.
  const usage = section(body, "Usage");
  assert.match(usage, /\| Pageviews \| 54 \| 43 \|/);
  assert.match(usage, /\| Folder created \| 5 \| 2 \|/);
  assert.match(usage, /\| Share URL copied \| 7 \| 0 \|/);
  assert.match(usage, /\| v2 \| 10 \| 8 \| 25 \| 20 \|/);
  assert.match(usage, /\| legacy \| 3 \| 5 \| 0 \| 0 \|/);
  assert.match(usage, /\| invalid \| 1 \| 0 \| 0 \| 0 \|/);

  // 6. Learned: instruction changes, and four-week trends, oldest week first.
  const learned = section(body, "Learned");
  assert.match(learned, /#104 Retro: cite run ids/);
  assert.match(learned, /#105 Owner tweak/);
  assert.doesNotMatch(learned, /#103/);
  assert.match(learned, /\| Fix runs succeeded \| 0 of 0 \| 1 of 2 \| 0 of 0 \| 2 of 3 \|/);
  assert.match(learned, /\| Rollbacks \| 1 \| 0 \| 0 \| 1 \|/);
  assert.match(learned, /\| Stuck signals \| 1 \| 0 \| 0 \| 1 \|/);
  assert.match(learned, /\| Vetoes \| 1 \| 0 \| 0 \| 2 \|/);
  assert.match(learned, /\| First-attempt Gate failures \| 0 \| 1 \| 0 \| 1 \|/);

  // 7. New Ideas with veto deadlines.
  const ideas = section(body, "New Ideas");
  assert.match(ideas, new RegExp(`#110 Idea: URL guides.*${day(at(8))} \\d{2}:\\d{2} UTC`));
  assert.match(ideas, new RegExp(`#114 Idea: a changelog page.*${day(at(9))} \\d{2}:\\d{2} UTC`), "a material change restarts the window");
  assert.doesNotMatch(ideas, /#111|#112/);

  // 8. Ideas acted on, and metric follow-ups due.
  const acted = section(body, "Ideas acted on");
  assert.match(acted.split("**Metric follow-ups due**")[0], /#111 Idea: copy button/);
  assert.match(acted, new RegExp(`check.*${day(at(10))}.*weekly visitors to /guides`, "i"));

  // 9–10. Open Asks with age, stuck signals.
  const askAge = Math.floor((Date.now() - Date.parse(at(-3))) / DAY);
  assert.match(section(body, "Open Asks"), new RegExp(`#120 Ask: turn on Dependabot alerts.*${askAge} days`));
  const stuck = section(body, "Stuck signals");
  assert.match(stuck, /#130 Stuck: flaky e2e test/);
  assert.doesNotMatch(stuck, /#131/);

  // 11. Event registry changes on main during the week.
  const registry = section(body, "Event registry changes");
  assert.match(registry, /Renamed.*Share URL clicked.*Share link clicked/);
  assert.match(registry, /Removed.*Theme toggled/);
  assert.match(registry, /Added.*URL moved/);
  assert.match(registry, /Removed.*\/s\/:legacy/);
  assert.match(registry, /Added.*\/s\/:v3/);

  // 12. Claude usage peaks this week.
  const claudeUsage = section(body, "Claude usage");
  assert.match(claudeUsage, /5-hour.*72%.*fix b/);
  assert.match(claudeUsage, /weekly.*41%.*improve open-1/);

  // Last week's report closed and unpinned; this one pinned.
  assert.deepEqual(patches(140).at(-1), { state: "closed", state_reason: "completed" });
  const mutations = graphql();
  assert.ok(mutations.some((m) => /unpinIssue/.test(m.query) && m.variables.id === "I_140"), "last week's unpinned");
  assert.ok(mutations.some((m) => /pinIssue/.test(m.query) && !/unpin/.test(m.query) && m.variables.id === "I_150"), "this week's pinned");

  const [line] = s.runLog().filter((l) => l.loop === "report");
  assert.equal(line.item, week.label);
});

test("a second run in the same week updates that week's report instead of opening another", async () => {
  const s = setup();
  fakeEverythingElse();
  s.markVerified("0123456789abcdef0123456789abcdef01234567");
  fakeGitHub({ issues: [{ number: 150, title: `Weekly report ${week.label}`, body: marked("draft"), created_at: at(7), labels: ["autonomy:report"] }] });

  const { code, output } = await s.run();

  assert.equal(code, 0, output);
  assert.equal(created().length, 0);
  const [update] = patches(150);
  assert.match(String(update.body), /## North Star/);
  assert.match(String(update.body), /`main` is at [0-9a-f]{7}: not verified by a full Gate run yet/);
  assert.ok(graphql().some((m) => /pinIssue/.test(m.query) && m.variables.id === "I_150"));
});

test("a section that can't be gathered says why, and a failed summary run doesn't stop the report", async () => {
  const s = setup({ runs: [[{ emit: result({ isError: true, text: "boom" }) }, { exit: 1 }]] });
  fake.respond("goatcounter", "GET", "/api/v0/stats/hits", { status: 500, body: { error: "down" } });
  fakeSearchConsole(() => ({ clicks: 0, impressions: 0 }));
  fake.respond("sentry", "GET", SENTRY_ISSUES, { body: [] });
  fake.respond("netlify", "GET", `/sites/${SITE}/deploys`, { body: [] });
  fakeGitHub();

  const { code, output } = await s.run();

  assert.equal(code, 0, output);
  const body = reportBody();
  assert.match(section(body, "North Star"), /_Unavailable: GoatCounter: GET \/stats\/hits answered 500/);
  assert.match(section(body, "Usage"), /_Unavailable: GoatCounter/);
  assert.match(section(body, "Summary"), /_No summary this week: the summary run (failed|ended)/);
  assert.match(section(body, "Shipped"), /Nothing merged this week\./);
});

test("a rate-limited service is asked again after the wait it names, and a missing Search Console key costs only its columns", async () => {
  const s = setup();
  fakeEverythingElse();
  let limited = 0;
  fake.respond("goatcounter", "GET", "/api/v0/stats/hits", () => {
    if (limited++ === 0) return { status: 429, headers: { "retry-after": "1" }, body: { error: "rate limited exceeded; try again in 520ms" } };
    return { body: { hits: [{ path: "/", event: false, count: 9 }], more: false } };
  });
  fakeGitHub();

  const { code, output } = await s.run({ SEARCH_CONSOLE_KEY_FILE: "" });

  assert.equal(code, 0, output);
  const northStar = section(reportBody(), "North Star");
  assert.match(northStar, /\*\*9\*\* weekly visitors/);
  assert.match(northStar, /Search Console: _Unavailable: SEARCH_CONSOLE_KEY_FILE is not set_/, "and a missing Search Console key doesn't hide the visitors");
});

test("production deploys are counted across pages of Netlify's deploy list", async () => {
  const s = setup();
  fakeEverythingElse();
  const previews = Array.from({ length: 100 }, (_, n) => ({ id: `p${n}`, context: "deploy-preview", state: "ready", created_at: at(5) }));
  const older = [
    { id: "d1", context: "production", state: "ready", created_at: at(2) },
    { id: "d2", context: "production", state: "error", created_at: at(1) },
    { id: "d0", context: "production", state: "ready", created_at: at(-2) },
  ];
  fake.respond("netlify", "GET", `/sites/${SITE}/deploys`, (r) => ({ body: r.query.page === "2" ? older : r.query.page === "1" ? previews : [] }));
  fakeGitHub();

  const { code, output } = await s.run();

  assert.equal(code, 0, output);
  assert.match(section(reportBody(), "Production health"), /2 production deploys: 1 ready, 1 failed/);
});

test("a token expiring within 30 days gets one renewal Ask; later or unknown expiries get none", async () => {
  const soon = new Date(Date.now() + 29 * DAY).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 31 * DAY).toISOString().slice(0, 10);

  const s = setup({ report: { tokenExpiry: { "setup-token": soon, netlify: later } } });
  fakeEverythingElse();
  fakeGitHub();
  assert.equal((await s.run()).code, 0);
  const asks = created().filter((r) => (r.body as { title: string }).title.startsWith("Ask:"));
  assert.equal(asks.length, 1);
  const ask = asks[0].body as { title: string; body: string; labels: string[] };
  assert.match(ask.title, new RegExp(`Ask: renew the setup-token before ${soon}`));
  assert.deepEqual(ask.labels, ["autonomy:ask"]);
  assert.ok(ask.body.includes(AGENT_MARKER));
  assert.match(ask.body, /claude setup-token/);
  assert.match(ask.body, /If you say no/);
  assert.match(section(reportBody(), "Production health"), new RegExp(`setup-token expires ${soon}`));

  fake.reset();
  const again = setup({ report: { tokenExpiry: { "setup-token": soon, netlify: null } } });
  fakeEverythingElse();
  fakeGitHub({ issues: [{ number: 160, title: `Ask: renew the setup-token before ${soon}`, body: marked("renew"), created_at: at(1), labels: ["autonomy:ask"] }] });
  assert.equal((await again.run()).code, 0);
  assert.equal(created().filter((r) => (r.body as { title: string }).title.startsWith("Ask:")).length, 0, "no second Ask while one is open");
  assert.match(section(reportBody(), "Production health"), /Netlify token: expiry not set in autonomy\/report\.json/);
});

test("the report config is locked, and the timer starts the report on Mondays at 07:00", () => {
  const config = JSON.parse(readFileSync(join(ROOT, "autonomy/report.json"), "utf8"));
  assert.equal(config.renewalAskDays, 30);
  assert.deepEqual(Object.keys(config.tokenExpiry).sort(), ["netlify", "setup-token"]);
  const gateFiles = readFileSync(join(ROOT, "machinery/hooks/gate-files.ts"), "utf8");
  assert.match(gateFiles, /autonomy\\\/report\\\.json/);

  const dir = mkdtempSync(join(tmpdir(), "units-"));
  const units = ["autonomy-report.service", "autonomy-report.timer"];
  for (const unit of units) copyFileSync(join(ROOT, "machinery/systemd", unit), join(dir, unit));
  const verify = spawnSync("systemd-analyze", ["--user", "verify", ...units.map((u) => join(dir, u))], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stderr, "");
  assert.match(readFileSync(join(dir, "autonomy-report.timer"), "utf8"), /^OnCalendar=Mon \*-\*-\* 07:00:00$/m);
  assert.match(readFileSync(join(dir, "autonomy-report.service"), "utf8"), /^ExecStart=\/usr\/bin\/env node machinery\/report\.ts$/m);
});
