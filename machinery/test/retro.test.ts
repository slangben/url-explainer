/**
 * The Retro run, as a process against fake GitHub, a state directory with the
 * week's run log, signals and transcripts, a local stand-in for the GitHub
 * repo, and the stub claude.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFakeServices, type FakeServices } from "./fake-services.ts";
import { makeGitHubRepo } from "./github-repo.ts";
import { result, scriptClaude, type Step } from "./stub-claude/index.ts";
import { AGENT_MARKER } from "../github/marker.ts";
import { IDEA_ACTED_MARKER } from "../improve/queue.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const RETRO = join(ROOT, "machinery/retro.ts");
const REPO = "/repos/owner/repo";
const DAY = 86_400_000;

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

const marked = (text: string) => `🤖 ${text}\n\n${AGENT_MARKER}`;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const runId = (loop: string, days: number) => `${loop}-${daysAgo(days).replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${1000 + days}`;

function setup(runs: Step[][] = [[{ emit: result({ text: "Opened #90 and #91." }) }]]) {
  const github = makeGitHubRepo();
  const dir = mkdtempSync(join(tmpdir(), "retro-"));
  const stateDir = join(dir, "state");
  mkdirSync(join(stateDir, "runs"), { recursive: true });
  const runnerConfig = join(dir, "runner.json");
  writeFileSync(runnerConfig, JSON.stringify({ usageGate: false, usageLimit: 0.9, pingModel: "haiku", timeoutMinutes: 1, maxTurns: 5, stopGraceSeconds: 1, killGraceSeconds: 1, lockPollSeconds: 0.1, setup: [] }));
  const claude = scriptClaude(runs);
  const append = (file: string, lines: unknown[]) => writeFileSync(join(stateDir, file), lines.map((l) => JSON.stringify(l) + "\n").join(""), { flag: "a" });

  return {
    stateDir,
    append,
    transcript(id: string, events: unknown[]) {
      writeFileSync(join(stateDir, "runs", `${id}.jsonl`), events.map((e) => JSON.stringify(e) + "\n").join(""));
    },
    invocations: () => claude.invocations(),
    prompts: () => claude.invocations().map((call) => call.args[call.args.indexOf("-p") + 1]),
    runLog: () => readFileSync(join(stateDir, "runs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    savedInputs: () => {
      const folder = join(stateDir, "retro");
      const [file] = existsSync(folder) ? readdirSync(folder) : [];
      return file ? readFileSync(join(folder, file), "utf8") : "";
    },
    run() {
      const child = spawn(process.execPath, [RETRO], {
        env: { ...process.env, ...fake.env, ...claude.env, AUTONOMY_REPO: github.repo, AUTONOMY_STATE_DIR: stateDir, AUTONOMY_CONFIG: runnerConfig },
      });
      let output = "";
      child.stdout.on("data", (c) => (output += c));
      child.stderr.on("data", (c) => (output += c));
      return new Promise<{ code: number | null; output: string }>((r) => child.on("close", (code) => r({ code, output })));
    },
  };
}

/** A Bash call and its result, as they appear in a run's stream-json transcript. */
function bash(id: string, command: string, output: string, isError: boolean, background = false) {
  return [
    { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command, ...(background ? { run_in_background: true } : {}) } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: [{ type: "text", text: output }] }] } },
  ];
}

interface FakeItem {
  number: number;
  title: string;
  body: string;
  created_at: string;
  updated_at?: string;
  closed_at?: string | null;
  state?: string;
  labels?: string[];
  pull_request?: { merged_at: string | null };
  events?: { event: string; label?: { name: string }; created_at: string }[];
}

interface FakeComment {
  id: number;
  number: number;
  body: string;
  created_at: string;
  bot?: boolean;
  review?: boolean;
}

function fakeGitHub({ items = [] as FakeItem[], comments = [] as FakeComment[] } = {}) {
  fake.respond("github", "GET", `${REPO}/issues`, (r) => ({
    body: items
      .filter((i) => (i.updated_at ?? i.closed_at ?? i.created_at) >= r.query.since)
      .map((i) => ({ state: i.closed_at ? "closed" : "open", closed_at: null, ...i, labels: (i.labels ?? []).map((name) => ({ name })) })),
  }));
  const shape = (c: FakeComment) => ({
    id: c.id,
    body: c.body,
    created_at: c.created_at,
    updated_at: c.created_at,
    html_url: `https://github.com/owner/repo/issues/${c.number}#c${c.id}`,
    user: { login: c.bot ? "netlify[bot]" : "owner", type: c.bot ? "Bot" : "User" },
    ...(c.review ? { pull_request_url: `https://api.github.com/repos/owner/repo/pulls/${c.number}` } : { issue_url: `https://api.github.com/repos/owner/repo/issues/${c.number}` }),
  });
  fake.respond("github", "GET", `${REPO}/issues/comments`, (r) => ({ body: comments.filter((c) => !c.review && c.created_at >= r.query.since).map(shape) }));
  fake.respond("github", "GET", `${REPO}/pulls/comments`, (r) => ({ body: comments.filter((c) => c.review && c.created_at >= r.query.since).map(shape) }));
  for (const item of items) {
    fake.respond("github", "GET", `${REPO}/issues/${item.number}/comments`, { body: comments.filter((c) => c.number === item.number && !c.review).map(shape) });
    fake.respond("github", "GET", `${REPO}/issues/${item.number}/events`, { body: item.events ?? [] });
  }
}

test("the runner starts the retro skill with the week's inputs, and leaves out what is older or not the owner's", async () => {
  const s = setup();
  s.append("runs.jsonl", [
    { loop: "improve", item: "open-1", outcome: "completed", pr: null, start: daysAgo(10), durationSeconds: 60, peakUsage: null, note: "last week's run" },
    { loop: "fix", item: "sentry-1", outcome: "failed", pr: null, start: daysAgo(3), durationSeconds: 900, peakUsage: null, note: "The Gates failed on a flaky e2e test twice." },
    { loop: "improve", item: "open-2", outcome: "timeout", pr: "https://github.com/owner/repo/pull/77", start: daysAgo(2), durationSeconds: 2700, peakUsage: null, note: "Ran out of time rebasing." },
  ]);
  s.append("signals.jsonl", [
    { id: "production-broken-old", priority: 1, kind: "production-broken", summary: "Production was broken by 1111111 and rolled back", details: "old", createdAt: daysAgo(12) },
    { id: "production-broken-abc", priority: 1, kind: "production-broken", sha: "abc", summary: "Production was broken by abc1234 and rolled back to def5678", details: "the smoke checks failed:\n- /: answered 500", createdAt: daysAgo(4) },
    { id: "netlify-build-failed-x", priority: 3, kind: "netlify-build-failed", summary: "A build failed", details: "log", createdAt: daysAgo(4) },
  ]);
  const fixRun = runId("fix", 3);
  s.transcript(fixRun, [
    ...bash("t1", "cat scripts/gates.sh", "#!/usr/bin/env bash", false),
    ...bash("t2", "scripts/gates.sh 2>&1 | tail -50", "== Gate: lint ==\nok\n== Gate: typecheck ==\ne2e/x.spec.ts(5,9): error TS1501: This regular expression flag is only available when targeting 'es2018' or later.", true),
    ...bash("t3", "scripts/gates.sh", "All Gates passed.", false),
  ]);
  const backgroundRun = runId("improve", 2);
  s.transcript(backgroundRun, [
    ...bash("b1", "scripts/gates.sh > /tmp/g.log", "Command running in background with ID: x", false, true),
    ...bash("b2", "yarn gates", "== Gate: lint ==\n✖ 1 problem (0 errors, 1 warning)", true),
  ]);
  const passedFirst = runId("report", 1);
  s.transcript(passedFirst, [...bash("p1", "bash scripts/gates.sh", "All Gates passed.", false), ...bash("p2", "scripts/gates.sh", "== Gate: build ==\nlater failure", true)]);
  s.transcript(runId("improve", 9), [...bash("o1", "scripts/gates.sh", "== Gate: lint ==\nlast week's failure", true)]);
  fakeGitHub({
    items: [
      { number: 50, title: "Fix runs park the flaky test", body: marked("Stuck after 3 Fix runs."), created_at: daysAgo(3), labels: ["autonomy:stuck"] },
      { number: 51, title: "Idea: a glossary page", body: marked("**Hypothesis:** …"), created_at: daysAgo(6), updated_at: daysAgo(1), labels: ["autonomy:idea", "autonomy:vetoed"], events: [{ event: "labeled", label: { name: "autonomy:vetoed" }, created_at: daysAgo(1) }] },
      { number: 52, title: "Idea: a dark mode toggle", body: marked("**Hypothesis:** …"), created_at: daysAgo(8), closed_at: daysAgo(2), labels: ["autonomy:idea"] },
      { number: 53, title: "Idea: share counts", body: marked("**Hypothesis:** …"), created_at: daysAgo(9), closed_at: daysAgo(1), labels: ["autonomy:idea"] },
      { number: 54, title: "Bump everything", body: marked("Upgrades all dependencies."), created_at: daysAgo(4), closed_at: daysAgo(3), pull_request: { merged_at: null } },
      { number: 55, title: "Merged fine", body: marked("A good PR."), created_at: daysAgo(4), closed_at: daysAgo(3), pull_request: { merged_at: daysAgo(3) } },
      { number: 56, title: "Old stuck", body: marked("Stuck long ago."), created_at: daysAgo(30), labels: ["autonomy:stuck"] },
    ],
    comments: [
      { id: 1, number: 51, body: "Not this one: a glossary page is off-purpose.", created_at: daysAgo(1) },
      { id: 2, number: 53, body: marked(`Built in #60. ${IDEA_ACTED_MARKER}`), created_at: daysAgo(1) },
      { id: 3, number: 54, body: "Too big: one dependency per PR, please.", created_at: daysAgo(3) },
      { id: 4, number: 55, body: "Nice, but say how you verified it next time.", created_at: daysAgo(3) },
      { id: 5, number: 55, body: marked("Deploy judged good."), created_at: daysAgo(3) },
      { id: 6, number: 55, body: "Deploy preview ready!", created_at: daysAgo(3), bot: true },
      { id: 7, number: 55, body: "Name this helper after what it does.", created_at: daysAgo(3), review: true },
      { id: 8, number: 55, body: "An owner comment from last month.", created_at: daysAgo(20) },
    ],
  });

  const { code, output } = await s.run();
  assert.equal(code, 0, output);

  const [prompt] = s.prompts();
  assert.equal(s.prompts().length, 1);
  assert.match(prompt, /^\/mattpocock-skills:retro /, "the plugin's retro skill starts the run");
  assert.ok(prompt.includes("docs/autonomy/retro.md"), "and the run is pointed at the rules doc");

  // The week's run log, not last week's.
  assert.match(prompt, /fix sentry-1: failed, 15 min\. The Gates failed on a flaky e2e test twice\./);
  assert.match(prompt, /improve open-2: timeout \(https:\/\/github\.com\/owner\/repo\/pull\/77\).*Ran out of time rebasing\./);
  assert.doesNotMatch(prompt, /last week's run/);

  // Rollbacks, with their reason; not other signals, not old ones.
  assert.match(prompt, /Production was broken by abc1234 and rolled back to def5678[\s\S]*\/: answered 500/);
  assert.doesNotMatch(prompt, /1111111|A build failed/);

  // First-attempt Gate failures: only the first Gate run with a result, and only this week's.
  assert.ok(prompt.includes(fixRun), "the failing run is named");
  assert.match(prompt, /failed at the typecheck Gate[\s\S]*error TS1501/);
  const gateSection = prompt.split("## First-attempt Gate failures")[1].split("\n## ")[0];
  assert.match(gateSection, new RegExp(`${backgroundRun} failed at the lint Gate`), "a Gate run in the background has no result, so the next one counts");
  assert.ok(!gateSection.includes(passedFirst), "a run whose first Gate run passed has no first-attempt failure");
  assert.doesNotMatch(prompt, /last week's failure/);

  // Stuck issues, vetoes with their reasons, and PRs closed without merging.
  assert.match(prompt, /#50 Fix runs park the flaky test/);
  assert.doesNotMatch(prompt, /#56/);
  assert.match(prompt, /#51 Idea: a glossary page \(vetoed\)[\s\S]*a glossary page is off-purpose/);
  assert.match(prompt, /#52 Idea: a dark mode toggle \(closed\)/);
  assert.doesNotMatch(prompt, /#53/, "an Idea closed because it was built isn't a veto");
  assert.match(prompt, /#54 Bump everything \(closed without merging\)[\s\S]*one dependency per PR/);
  assert.doesNotMatch(prompt, /#55 Merged fine \(closed/);

  // Owner comments: the owner's, this week's, review comments included.
  assert.match(prompt, /say how you verified it next time/);
  assert.match(prompt, /Name this helper after what it does/);
  assert.doesNotMatch(prompt, /Deploy judged good|Deploy preview ready|from last month/);
  assert.equal(prompt.split("a glossary page is off-purpose").length, 2, "a veto's reason isn't repeated under owner comments");

  // The transcripts are named so the run can read further.
  assert.ok(prompt.includes(join(s.stateDir, "runs", `${fixRun}.jsonl`)));

  const [line] = s.runLog().filter((l) => l.loop === "retro");
  assert.equal(line.outcome, "completed");
  assert.match(line.item, /^weekly-\d{4}-\d{2}-\d{2}$/);
  assert.match(s.savedInputs(), /Production was broken by abc1234/, "the inputs are kept in the state directory");
});

test("a quiet week still starts the retro, saying there was nothing in each input", async () => {
  const s = setup([[{ emit: result({ text: "NOTHING TO CHANGE: a quiet week." }) }]]);
  fakeGitHub();

  const { code, output } = await s.run();

  assert.equal(code, 0, output);
  const [prompt] = s.prompts();
  for (const heading of ["Run log", "Rollbacks", "First-attempt Gate failures", "Stuck issues", "Vetoes", "Owner comments"]) {
    assert.match(prompt, new RegExp(`## ${heading}\\n\\n_None this week\\._`), heading);
  }
});

test("an input that can't be gathered says why, and the retro still runs", async () => {
  const s = setup();
  fake.respond("github", "GET", `${REPO}/issues`, { status: 502, body: { message: "bad gateway" } });
  fake.respond("github", "GET", `${REPO}/issues/comments`, { body: [] });
  fake.respond("github", "GET", `${REPO}/pulls/comments`, { body: [] });

  const { code, output } = await s.run();

  assert.equal(code, 0, output);
  assert.match(s.prompts()[0], /## Vetoes\n\n_Unavailable: GitHub: GET \/repos\/owner\/repo\/issues answered 502/);
});

test("a very long week is cut to fit the prompt, pointing at the full inputs", async () => {
  const s = setup();
  s.append(
    "runs.jsonl",
    Array.from({ length: 400 }, (_, n) => ({ loop: "fix", item: `s-${n}`, outcome: "failed", pr: null, start: daysAgo(1), durationSeconds: 1, peakUsage: null, note: "x".repeat(499) })),
  );
  fakeGitHub();

  await s.run();

  const [prompt] = s.prompts();
  assert.ok(prompt.length < 100_000, `prompt is ${prompt.length} characters`);
  assert.match(prompt, /cut short here; the full inputs are in .*retro\/\d{4}-\d{2}-\d{2}\.md/);
  assert.ok(s.savedInputs().length > 200_000, "the saved inputs are complete");
});

test("the Retro rules doc holds the rules the prompt points to", () => {
  const skill = readFileSync(join(ROOT, "docs/autonomy/retro.md"), "utf8");
  assert.match(skill, /^# Retro run\n/);
  assert.match(skill, /one PR per change/i);
  assert.match(skill, /cite[s]? (its|the) evidence/i);
  assert.match(skill, /remov/i);
  assert.match(skill, /200 lines/);
  assert.match(skill, /NOTHING TO CHANGE/);
  assert.match(skill, /Ask/);
  assert.match(skill, /autonomy\/retro-/);
});

test("runs may read the transcripts and saved inputs the Retro prompt points to", () => {
  const { permissions } = JSON.parse(readFileSync(join(ROOT, ".claude/settings.json"), "utf8")) as { permissions: { allow: string[] } };
  assert.ok(permissions.allow.includes("Read(~/.local/state/autonomy/runs/**)"));
  assert.ok(permissions.allow.includes("Read(~/.local/state/autonomy/retro/**)"));
});

test("the Retro timer fires after the Improve run's, and the service waits for the Improve run", () => {
  const dir = mkdtempSync(join(tmpdir(), "units-"));
  const units = ["autonomy-retro.service", "autonomy-retro.timer", "autonomy-improve.service"];
  for (const unit of units) copyFileSync(join(ROOT, "machinery/systemd", unit), join(dir, unit));
  const verify = spawnSync("systemd-analyze", ["--user", "verify", ...units.map((u) => join(dir, u))], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stderr, "");
  const service = readFileSync(join(dir, "autonomy-retro.service"), "utf8");
  assert.match(service, /^After=autonomy-improve\.service$/m);
  assert.match(service, /^ExecStart=\/usr\/bin\/env node machinery\/retro\.ts$/m);
  assert.match(service, /^UnsetEnvironment=ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN$/m);
  const improveTimer = readFileSync(join(ROOT, "machinery/systemd/autonomy-improve.timer"), "utf8");
  assert.match(improveTimer, /^OnCalendar=Sun \*-\*-\* 03:00:00$/m);
  assert.match(readFileSync(join(dir, "autonomy-retro.timer"), "utf8"), /^OnCalendar=Sun \*-\*-\* 03:05:00$/m);
});
