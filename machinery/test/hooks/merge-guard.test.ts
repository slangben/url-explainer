import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bash, makeRepo, runGuard } from "./harness.ts";
import { startFakeServices, type FakeServices } from "../fake-services.ts";
import { readDeployState, writeDeployState } from "../../deploy/state.ts";

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

/**
 * A repo whose origin/main has merging switched as given, an agent branch with
 * a commit (the PR's head), and PR #7 for it on the fake GitHub.
 */
function setup({
  merging = "on",
  change = { "app/page.tsx": "export default function Home() {}\n" } as Record<string, string>,
  message = "Fix the page",
  labels = [] as string[],
  verified = true,
} = {}) {
  const r = makeRepo({
    "autonomy/merging": `${merging}\n`,
    "app/page.tsx": "export default function Page() {}\n",
    "scripts/gates.sh": "eslint\n",
    "e2e/required-flows.ts": 'export const flows = [\n  "a",\n];\n',
    "e2e/__snapshots__/page.png": "png",
  });
  const head = r.commit(message, change);
  if (verified) appendFileSync(join(r.dir, ".git", "autonomy-verified"), `0000000\n${head}\n`);
  const pr = { number: 7, head: { sha: head, ref: "autonomy/fix-test" }, labels: labels.map((name) => ({ name })) };
  fake.respond("github", "GET", "/repos/owner/repo/pulls/7", { body: pr });
  fake.respond("github", "GET", "/repos/owner/repo/pulls", (request) => ({
    body: request.query.head === "owner:autonomy/fix-test" && request.query.state === "open" ? [pr] : [],
  }));
  const stateDir = mkdtempSync(join(tmpdir(), "autonomy-state-"));
  // The deploy watcher has judged main's newest commit.
  writeDeployState(stateDir, { last_good_deploy_id: "d1", last_good_sha: r.git("rev-parse", "origin/main"), mode: "auto", last_judged_sha: r.git("rev-parse", "origin/main") });
  const env = { ...fake.env, AUTONOMY_STATE_DIR: stateDir };
  return { ...r, head, stateDir, merge: (command = "gh pr merge 7 --squash") => runGuard("merge-guard", bash(command), { projectDir: r.dir, env }) };
}

test("denies merging while merging is off, the initial state", async () => {
  const s = setup({ merging: "off" });
  const result = await s.merge();
  assert.equal(result.decision, "deny");
  assert.match(result.reason, /merging is off/);
});

test("treats a missing merging switch as off", async () => {
  const r = makeRepo({ "app/page.tsx": "x\n" });
  const result = await runGuard("merge-guard", bash("gh pr merge 7"), { projectDir: r.dir, env: fake.env });
  assert.match(result.reason, /merging is off/);
});

test("reads the switch from origin/main, not from the branch", async () => {
  const s = setup({ merging: "off", change: { "autonomy/merging": "on\n" } });
  assert.match((await s.merge()).reason, /merging is off/);
});

test("allows merging a verified PR that doesn't weaken a Gate, once merging is on", async () => {
  const s = setup();
  for (const command of ["gh pr merge 7 --squash", "gh pr merge https://github.com/owner/repo/pull/7", "gh pr merge --squash --delete-branch"]) {
    assert.equal((await s.merge(command)).decision, "allow", command);
  }
});

test("denies merging during a deploy watch", async () => {
  const s = setup();
  mkdirSync(s.stateDir, { recursive: true });
  writeFileSync(join(s.stateDir, "deploy-watch"), "");
  const result = await s.merge();
  assert.equal(result.decision, "deny");
  assert.match(result.reason, /deploy watch is in progress/);
});

test("denies merging before the deploy watcher has judged any deploy", async () => {
  const s = setup();
  rmSync(join(s.stateDir, "deploy-state.json"));
  assert.match((await s.merge()).reason, /hasn't judged a deploy yet/);
});

test("denies merging while the deploy watcher is stuck", async () => {
  const s = setup();
  writeDeployState(s.stateDir, { ...readDeployState(s.stateDir)!, mode: "stuck" });
  assert.match((await s.merge()).reason, /stuck after a failed rollback/);
});

test("denies merging while main's newest commit hasn't been judged, e.g. right after another merge", async () => {
  const s = setup();
  // Another merge landed on GitHub; the watcher hasn't judged it yet.
  s.git("push", "-q", "origin", `${s.head}:main`);
  const result = await s.merge();
  assert.equal(result.decision, "deny");
  assert.match(result.reason, /hasn't been judged yet/);
});

test("denies merging a head the Gate runner hasn't passed", async () => {
  const s = setup({ verified: false });
  const result = await s.merge();
  assert.equal(result.decision, "deny");
  assert.match(result.reason, /Gate runner hasn't passed on PR #7's head/);
});

test("denies merging a PR whose diff changes a locked file", async () => {
  const s = setup({ change: { "scripts/gates.sh": "true\n" } });
  const result = await s.merge();
  assert.equal(result.decision, "deny");
  assert.match(result.reason, /weakens a Gate/);
  assert.match(result.reason, /scripts\/gates.sh is the Gate runner/);
});

test("judges additions-only files by the PR's whole diff", async () => {
  assert.equal((await setup({ change: { "e2e/required-flows.ts": 'export const flows = [\n  "a",\n  "b",\n];\n' } }).merge()).decision, "allow");
  assert.equal((await setup({ change: { "e2e/required-flows.ts": "export const flows = [];\n" } }).merge()).decision, "deny");
});

test("denies a deleted Gate definition file", async () => {
  const s = setup();
  s.git("rm", "-q", "e2e/required-flows.ts");
  const head = s.commit("Remove flows");
  appendFileSync(join(s.dir, ".git", "autonomy-verified"), `${head}\n`);
  fake.respond("github", "GET", "/repos/owner/repo/pulls/7", { body: { number: 7, head: { sha: head, ref: "autonomy/fix-test" }, labels: [] } });
  assert.match((await s.merge()).reason, /deletes it/);
});

test("denies a snapshot baseline change unless the PR is a declared Design change", async () => {
  const change = { "e2e/__snapshots__/page.png": "new png" };
  assert.equal((await setup({ change }).merge()).decision, "deny");
  assert.equal((await setup({ change, labels: ["design-change"] }).merge()).decision, "allow");
  assert.equal((await setup({ change, message: "New look\n\nDesign-change: yes" }).merge()).decision, "allow");
});

test("denies merging a head that isn't in the local repository", async () => {
  const s = setup();
  const missing = "f".repeat(40);
  appendFileSync(join(s.dir, ".git", "autonomy-verified"), `${missing}\n`);
  fake.respond("github", "GET", "/repos/owner/repo/pulls/7", { body: { number: 7, head: { sha: missing, ref: "autonomy/fix-test" }, labels: [] } });
  assert.match((await s.merge()).reason, /isn't in the local repository/);
});

test("denies when it can't check, for example when GitHub fails", async () => {
  const s = setup();
  fake.respond("github", "GET", "/repos/owner/repo/pulls/7", { status: 502 });
  const result = await s.merge();
  assert.equal(result.decision, "deny");
  assert.match(result.reason, /could not check/);
});

test("denies merging through gh api", async () => {
  const s = setup();
  assert.equal((await s.merge("gh api -X PUT repos/owner/repo/pulls/7/merge")).decision, "deny");
});

test("finds a merge inside a longer command", async () => {
  const s = setup({ merging: "off" });
  assert.equal((await s.merge("yarn gates && gh pr merge 7 --squash")).decision, "deny");
});

test("allows other commands", async () => {
  const s = setup({ merging: "off" });
  for (const command of ["gh pr view 7", "gh pr create --fill", "git merge origin/main"]) {
    assert.equal((await s.merge(command)).decision, "allow", command);
  }
});
