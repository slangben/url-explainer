/**
 * The Improve run, as a process against fake Search Console, PageSpeed
 * Insights, GitHub and site, a local stand-in for the GitHub repo, and the
 * stub claude for its item runs.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FAKE_GOOGLE_ACCESS_TOKEN, startFakeServices, type FakeServices } from "./fake-services.ts";
import { makeGitHubRepo } from "./github-repo.ts";
import { result, scriptClaude, type Step } from "./stub-claude/index.ts";
import { AGENT_MARKER } from "../github/marker.ts";
import { IDEA_ACTED_MARKER, IDEA_CHANGED_MARKER } from "../improve/queue.ts";
import type { ImproveConfig } from "../improve.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const IMPROVE = join(ROOT, "machinery/improve.ts");
const REPO = "/repos/owner/repo";
const PROPERTY = "sc-domain:example.test";
const CONFIG = JSON.parse(readFileSync(join(ROOT, "autonomy/improve.json"), "utf8")) as ImproveConfig;
const DAY = 86_400_000;

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

const marked = (text: string) => `🤖 ${text}\n\n${AGENT_MARKER}`;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

interface FakeIssue {
  number: number;
  title: string;
  body: string;
  created_at: string;
  labels: string[];
  state?: string;
  comments?: { body: string; created_at: string }[];
  pull_request?: boolean;
}

function fakeGitHub({ issues = [] as FakeIssue[], prs = [] as { body: string }[] } = {}) {
  fake.respond("github", "GET", `${REPO}/issues`, (r) => {
    const label = r.query.labels;
    return {
      body: issues
        .filter((i) => (r.query.state === "all" ? true : (i.state ?? "open") === "open"))
        .filter((i) => !label || i.labels.includes(label))
        .map((i) => ({ state: "open", ...i, labels: i.labels.map((name) => ({ name })), pull_request: i.pull_request ? { url: "x" } : undefined })),
    };
  });
  for (const issue of issues) fake.respond("github", "GET", `${REPO}/issues/${issue.number}/comments`, { body: issue.comments ?? [] });
  fake.respond("github", "GET", `${REPO}/pulls`, { body: prs });
}

/** The site, PageSpeed Insights and Search Console, with data worth acting on. */
function fakeSeo() {
  const sitemap = `<?xml version="1.0"?><urlset><url><loc>${fake.url}/site/</loc></url><url><loc>${fake.url}/site/guide</loc></url></urlset>`;
  fake.respond("site", "GET", "/", { body: '<html><script type="application/ld+json">{"@type":"WebApplication"}</script></html>', headers: { "content-type": "text/html" } });
  fake.respond("site", "GET", "/sitemap.xml", { body: sitemap, headers: { "content-type": "application/xml" } });
  for (const path of ["/s/legacy-link"]) fake.respond("site", "GET", path, { body: "<html>no structured data</html>", headers: { "content-type": "text/html" } });

  fake.respond("pagespeed", "GET", "/pagespeedonline/v5/runPagespeed", (r) => ({
    body: {
      lighthouseResult: {
        categories: { seo: { score: 0.82 }, performance: { score: r.query.url.endsWith("/") ? 0.97 : 0.64 } },
        audits: {
          "meta-description": { title: "Document has a meta description", score: 0 },
          "is-crawlable": { title: "Page isn't blocked from indexing", score: 1 },
          "screenshot-thumbnails": { title: "Screenshots", score: null, scoreDisplayMode: "informative" },
        },
      },
      originLoadingExperience: {
        overall_category: "FAST",
        metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 1800, category: "FAST" }, CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 2, category: "FAST" } },
      },
    },
  }));

  const site = encodeURIComponent(PROPERTY);
  fake.respond("search-console", "POST", `/webmasters/v3/sites/${site}/searchAnalytics/query`, (r) => {
    const dimension = (r.body as { dimensions: string[] }).dimensions[0];
    const rows =
      dimension === "query"
        ? [
            { keys: ["url parser online"], clicks: 1, impressions: 400, ctr: 0.0025, position: 8.4 },
            { keys: ["url explainer"], clicks: 30, impressions: 60, ctr: 0.5, position: 1.1 },
            { keys: ["rare query"], clicks: 0, impressions: 3, ctr: 0, position: 40 },
          ]
        : [{ keys: [`${fake.url}/site/`], clicks: 31, impressions: 463, ctr: 0.067, position: 5 }];
    return { body: { rows } };
  });
  fake.respond("search-console", "GET", `/webmasters/v3/sites/${site}/sitemaps`, {
    body: { sitemap: [{ path: "https://example.test/sitemap.xml", lastDownloaded: "2026-12-01T00:00:00Z", errors: "0", warnings: "0", contents: [{ type: "web", submitted: "2" }] }] },
  });
  fake.respond("search-console", "POST", "/v1/urlInspection/index:inspect", (r) => {
    const url = (r.body as { inspectionUrl: string }).inspectionUrl;
    const indexed = url.endsWith("/site/");
    return {
      body: {
        inspectionResult: {
          indexStatusResult: indexed
            ? { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-02T00:00:00Z" }
            : { verdict: "NEUTRAL", coverageState: "Discovered - currently not indexed" },
        },
      },
    };
  });
}

function setup(runs: Step[][] = [[{ emit: result({ text: "NOTHING TO DO: all good" }) }]], config: Partial<ImproveConfig> = {}) {
  const github = makeGitHubRepo();
  const dir = mkdtempSync(join(tmpdir(), "improve-"));
  const stateDir = join(dir, "state");
  const write = (name: string, value: unknown) => {
    writeFileSync(join(dir, name), JSON.stringify(value));
    return join(dir, name);
  };
  const improveConfig = write("improve.json", {
    ...CONFIG,
    ...config,
    seo: { ...CONFIG.seo, siteUrl: `${fake.url}/site`, searchConsoleSite: PROPERTY, ...config.seo },
  } satisfies ImproveConfig);
  const pollerConfig = write("poller.json", { requestsSince: "2026-06-01T00:00:00Z" });
  const deployConfig = write("deploy-watcher.json", { smokeLinks: [{ name: "legacy", data: "legacy-link", text: "x" }] });
  const runnerConfig = write("runner.json", { usageGate: false, usageLimit: 0.9, pingModel: "haiku", timeoutMinutes: 1, maxTurns: 5, stopGraceSeconds: 1, killGraceSeconds: 1, lockPollSeconds: 0.1, setup: [] });
  const claude = scriptClaude(runs);

  return {
    stateDir,
    prompts: () => claude.invocations().map((call) => call.args[call.args.indexOf("-p") + 1]),
    seoReport: () => {
      const dirPath = join(stateDir, "seo");
      const [file] = existsSync(dirPath) ? readdirSync(dirPath) : [];
      return file ? readFileSync(join(dirPath, file), "utf8") : "";
    },
    run(extraEnv: Record<string, string> = {}) {
      const child = spawn(process.execPath, [IMPROVE], {
        env: {
          ...process.env,
          ...fake.env,
          ...claude.env,
          AUTONOMY_REPO: github.repo,
          AUTONOMY_STATE_DIR: stateDir,
          AUTONOMY_IMPROVE_CONFIG: improveConfig,
          AUTONOMY_POLLER_CONFIG: pollerConfig,
          AUTONOMY_DEPLOY_CONFIG: deployConfig,
          AUTONOMY_CONFIG: runnerConfig,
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

test("the SEO pass gathers Lighthouse, Core Web Vitals, structured data and Search Console data", async () => {
  const s = setup();
  fakeGitHub();
  fakeSeo();

  const { code, output } = await s.run();
  assert.equal(code, 0, output);

  const report = s.seoReport();
  assert.match(report, /SEO 82, performance 97 \(mobile\)/);
  assert.match(report, /SEO 82, performance 64 \(mobile\)/, "the Share link page too");
  assert.match(report, /Document has a meta description \(`meta-description`\)/);
  assert.doesNotMatch(report, /Screenshots|is-crawlable/);
  assert.match(report, /origin-wide FAST: LCP 1800 \(FAST\), CLS 2 \(FAST\)/);
  assert.match(report, /\/site\/: WebApplication/);
  assert.match(report, /\/s\/legacy-link: none/);
  assert.match(report, /\| url parser online \| 400 \| 1 \| 0\.3% \| 8\.4 \|/);
  assert.doesNotMatch(report, /url explainer \||rare query/, "only many impressions with a low CTR");
  assert.match(report, /sitemap\.xml: last read 2026-12-01T00:00:00Z, 0 errors, 0 warnings, 2 web submitted/);
  assert.match(report, /\/site\/: PASS, Submitted and indexed/);
  assert.match(report, /\/site\/guide: NEUTRAL, Discovered - currently not indexed, last crawled never/);

  const sc = fake.requests("search-console");
  assert.ok(sc.every((r) => r.headers.authorization === `Bearer ${FAKE_GOOGLE_ACCESS_TOKEN}`));
  const query = sc.find((r) => r.path.endsWith("/searchAnalytics/query"))!.body as { startDate: string; endDate: string; dimensions: string[] };
  assert.equal((Date.parse(query.endDate) - Date.parse(query.startDate)) / DAY, CONFIG.seo.days);
  const psi = fake.requests("pagespeed")[0];
  assert.equal(psi.query.strategy, "mobile");

  // The open item gets the report.
  assert.match(s.prompts()[0], /This week's SEO pass:[\s\S]*url parser online/);
});

test("a section that can't be gathered says why, and the run goes on", async () => {
  const s = setup();
  fakeGitHub();
  fakeSeo();
  const { code } = await s.run({ SEARCH_CONSOLE_KEY_FILE: "/nonexistent/key.json" });
  assert.equal(code, 0);
  assert.match(s.seoReport(), /## Search Console: low CTR\n\n_Unavailable: ENOENT/);
  assert.match(s.seoReport(), /SEO 82/);
  assert.equal(s.prompts().length, 1);
});

test("a missing sitemap or page is reported as such, not as empty", async () => {
  const s = setup();
  fakeGitHub();
  fakeSeo();
  fake.respond("site", "GET", "/sitemap.xml", { status: 404, body: "not found" });
  fake.respond("site", "GET", "/s/legacy-link", { status: 500, body: "oops" });

  await s.run();

  assert.match(s.seoReport(), /## Index coverage and URL Inspection\n\n_Unavailable: .*\/sitemap\.xml answered 404_/);
  assert.match(s.seoReport(), /\/s\/legacy-link: answered 500/);
});

test("items run in order: Requests, then Ideas past their veto window, then open items; vetoed, closed and waiting Ideas are skipped", async () => {
  const s = setup([
    [{ emit: result({ text: "Opened #50" }) }],
    [{ emit: result({ text: "Built Idea #31" }) }],
    [{ emit: result({ text: "Built Idea #30" }) }],
    [{ emit: result({ text: "Updated next" }) }],
    [{ emit: result({ text: "NOTHING TO DO: nothing else worth doing" }) }],
  ]);
  const idea = (number: number, extra: Partial<FakeIssue> = {}): FakeIssue => ({
    number,
    title: `Idea ${number}`,
    body: marked(`**Evidence:** reasoning only\n**Score:** 2.00`),
    created_at: daysAgo(8),
    labels: ["autonomy:idea"],
    ...extra,
  });
  fakeGitHub({
    issues: [
      { number: 12, title: "Bigger share button", body: "Please", created_at: daysAgo(3), labels: [] },
      { number: 13, title: "Already in a PR", body: "Please", created_at: daysAgo(3), labels: [] },
      { number: 14, title: "A Bootstrap ticket", body: "Old", created_at: "2026-05-01T00:00:00Z", labels: [] },
      idea(30),
      idea(31, { body: marked(`**Evidence:** 400 impressions, 0.3% CTR\n**Score:** 2.00`) }),
      idea(32, { labels: ["autonomy:idea", "autonomy:vetoed"] }),
      idea(33, { state: "closed" }),
      idea(34, { created_at: daysAgo(2) }),
      idea(35, { comments: [{ body: marked(`Changed as asked ${IDEA_CHANGED_MARKER}`), created_at: daysAgo(1) }] }),
      idea(36, { comments: [{ body: "Not sure about this", created_at: daysAgo(1) }] }),
      idea(37, { comments: [{ body: marked(`Built in #40 ${IDEA_ACTED_MARKER}`), created_at: daysAgo(1) }] }),
      idea(38, { body: marked(`**Evidence:** reasoning only\n**Score:** 0.50`) }),
    ],
    prs: [{ body: "Fixes #13" }],
  });
  fakeSeo();

  const { output } = await s.run();

  const prompts = s.prompts();
  assert.ok(prompts.every((p) => p.startsWith("/improve Item: ")), "every run starts with the improve skill");
  assert.match(prompts[0], /^\/improve Item: the owner's Request, issue #12 /);
  assert.match(prompts[1], /^\/improve Item: Idea #31 /, "the evidence-backed Idea wins the tie");
  assert.match(prompts[2], /^\/improve Item: Idea #30 /);
  assert.match(prompts[3], /^\/improve Item: Idea #38 /, "a lower score comes later");
  assert.match(prompts[4], /^\/improve Item: choose the most valuable work yourself/);
  assert.match(prompts[4], /Done earlier in this Improve run:\n- request-12: completed Opened #50/);
  assert.equal(prompts.length, 5, "the open item found nothing to do: the run ends");
  for (const skipped of [
    /Request #13: an open PR handles it/,
    /Idea #32: vetoed/,
    /Idea #34: its veto window runs until/,
    /Idea #35: its veto window runs until/,
    /Idea #36: the owner's latest comment hasn't been answered/,
    /Idea #37: already acted on/,
  ]) {
    assert.match(output, skipped);
  }
  assert.doesNotMatch(output, /#33|#14\b/);
});

test("at most 5 items, and an item with nothing to do doesn't count", async () => {
  const s = setup([[{ emit: result({ text: "NOTHING TO DO: waiting on the owner" }) }], [{ emit: result({ text: "Done" }) }]]);
  fakeGitHub({
    issues: Array.from({ length: 8 }, (_, n) => ({ number: 60 + n, title: `Request ${n}`, body: "Please", created_at: daysAgo(8 - n), labels: [] })),
  });
  fakeSeo();

  await s.run();

  const prompts = s.prompts();
  assert.equal(prompts.length, 6, "1 with nothing to do, then 5 items");
  assert.match(prompts[5], /issue #65/);
});

test("a runner error stops the Improve run instead of failing every item the same way", async () => {
  const s = setup();
  fakeGitHub({
    issues: Array.from({ length: 3 }, (_, n) => ({ number: 60 + n, title: `Request ${n}`, body: "Please", created_at: daysAgo(8 - n), labels: [] })),
  });
  fakeSeo();
  const broken = join(s.stateDir, "..", "runner-broken.json");
  writeFileSync(broken, JSON.stringify({ usageGate: false, usageLimit: 0.9, pingModel: "haiku", timeoutMinutes: 1, maxTurns: 5, stopGraceSeconds: 1, killGraceSeconds: 1, lockPollSeconds: 0.1, setup: ["no-such-setup-command"] }));

  const { code, output } = await s.run({ AUTONOMY_CONFIG: broken });

  const runs = readFileSync(join(s.stateDir, "runs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(runs.length, 1, "one failed run, not one per item");
  assert.match(runs[0].note, /runner error/);
  assert.match(output, /runner itself failed/);
  assert.equal(code, 1);
});

test("a dropped connection while recounting the week's caps is retried, and the run goes on", async () => {
  const s = setup([[{ emit: result({ text: "Done" }) }], [{ emit: result({ text: "Done" }) }]], { maxItems: 2 });
  fakeGitHub();
  fakeSeo();
  let dropped = false;
  fake.respond("github", "GET", `${REPO}/issues`, () => {
    if (s.prompts().length === 1 && !dropped) {
      dropped = true;
      return { drop: true };
    }
    return { body: [] };
  });

  const { code, output } = await s.run();

  assert.ok(dropped, "the recount after the first item met a dropped connection");
  assert.equal(code, 0, output);
  assert.equal(s.prompts().length, 2, "the second item still ran");
});

test("the open item is told the week's remaining Idea and Design change allowance", async () => {
  const s = setup();
  fakeGitHub({
    issues: [
      { number: 70, title: "Idea A", body: marked("A"), created_at: daysAgo(2), labels: ["autonomy:idea"] },
      { number: 71, title: "Idea B", body: marked("B"), created_at: daysAgo(3), labels: ["autonomy:idea"], state: "closed" },
      { number: 72, title: "Old Idea", body: marked("C"), created_at: daysAgo(10), labels: ["autonomy:idea"] },
      { number: 73, title: "Owner's own", body: "Mine", created_at: daysAgo(1), labels: ["autonomy:idea"] },
      { number: 74, title: "New look", body: marked("PR"), created_at: daysAgo(1), labels: ["design-change"], pull_request: true, state: "closed" },
    ],
  });
  fakeSeo();

  await s.run();

  assert.match(s.prompts().at(-1)!, /you may still open 1 new Idea issue\(s\) and 0 Design change\(s\)/);
});

test("the Improve rules doc encodes the queue order, the caps, the Idea template and the markers the script reads; the skill points to it", () => {
  const stub = readFileSync(join(ROOT, ".claude/skills/improve/SKILL.md"), "utf8");
  assert.match(stub, /^---\nname: improve\n/);
  assert.ok(stub.includes("docs/autonomy/improve.md"), "the skill points to the rules doc");
  const skill = readFileSync(join(ROOT, "docs/autonomy/improve.md"), "utf8");
  const order = ["**Requests**", "**Ideas whose veto window has passed**", "**Dependency updates**", "**Coverage, refactors and technical SEO**", "**Design changes and new Ideas**"].map((s) => skill.indexOf(s));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), `queue order: ${order}`);
  assert.match(skill, new RegExp(`at most \\*\\*${CONFIG.designChangesPerWeek} Design change\\*\\* a week`));
  assert.match(skill, new RegExp(`at most \\*\\*${CONFIG.ideasPerWeek} new Ideas\\*\\* a week`));
  for (const field of ["Hypothesis", "Evidence", "Expected North Star effect", "Metric", "Check date", "Effort", "Undo", "Score"]) assert.ok(skill.includes(`**${field}:**`), field);
  assert.ok(skill.includes(IDEA_ACTED_MARKER) && skill.includes(IDEA_CHANGED_MARKER));
  assert.match(skill, /NOTHING TO DO/);
  assert.match(skill, /Design-change: yes/);
  assert.match(skill, /spam policies/);
});

test("the Improve timer and service pass systemd-analyze verify", () => {
  const dir = mkdtempSync(join(tmpdir(), "units-"));
  for (const unit of ["autonomy-improve.service", "autonomy-improve.timer"]) copyFileSync(join(ROOT, "machinery/systemd", unit), join(dir, unit));
  const verify = spawnSync("systemd-analyze", ["--user", "verify", join(dir, "autonomy-improve.service"), join(dir, "autonomy-improve.timer")], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stderr, "");
  assert.match(readFileSync(join(dir, "autonomy-improve.timer"), "utf8"), /^OnCalendar=Sun \*-\*-\* 03:00:00$/m);
});
