import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { bash, makeRepo, runGuard } from "./harness.ts";
import { startFakeServices, type FakeServices } from "../fake-services.ts";

let fake: FakeServices;
before(async () => {
  fake = await startFakeServices();
  // PR 12 is the owner's; PR 13 is the agent's.
  fake.respond("github", "GET", "/repos/owner/repo/pulls/12", { body: { number: 12, head: { sha: "a", ref: "owner-feature" }, labels: [] } });
  fake.respond("github", "GET", "/repos/owner/repo/pulls/13", { body: { number: 13, head: { sha: "b", ref: "autonomy/fix-x" }, labels: [] } });
  fake.respond("github", "GET", "/repos/owner/repo/pulls", (request) => ({
    body: request.query.head === "owner:autonomy/fix-test" ? [{ number: 13, head: { sha: "b", ref: "autonomy/fix-test" }, labels: [] }] : [],
  }));
});
after(() => fake.close());

const agentRepo = makeRepo({ "README.md": "x\n" });
const ownerRepo = makeRepo({ "README.md": "x\n" }, { branch: "owner-feature" });
const verdict = (command: string, repo = agentRepo) => runGuard("branch-guard", bash(command), { projectDir: repo.dir, env: fake.env });

for (const command of [
  "git push origin main",
  "git push origin HEAD:main",
  "git push origin +autonomy/fix-test:main",
  "git push origin refs/heads/autonomy/x:refs/heads/owner-feature",
  "git push origin --delete owner-feature",
  "git push origin :owner-feature",
  "git push --all origin",
  "git branch -D owner-feature",
  "git branch -m owner-feature autonomy/renamed",
  "git branch new-feature",
  "git checkout -b new-feature",
  "git switch -c new-feature",
  "git worktree add -b new-feature ../wt origin/main",
  "gh pr merge 12 --squash",
  "gh pr close 12",
  "gh pr comment 12 --body 'looks good'",
  "gh pr edit https://github.com/owner/repo/pull/12 --title x",
  "gh pr review 12 --approve",
  "gh pr create --head owner-feature --fill",
  "gh api -X PATCH repos/owner/repo/pulls/12 -f state=closed",
  "gh api -X DELETE repos/owner/repo/git/refs/heads/owner-feature",
]) {
  test(`denies \`${command}\``, async () => {
    const result = await verdict(command);
    assert.equal(result.decision, "deny");
    assert.match(result.reason, /Branch-guard/);
  });
}

test("denies pushing or opening a PR from a branch the agent didn't create", async () => {
  for (const command of ["git push", "git push -u origin HEAD", "gh pr create --fill"]) {
    const result = await verdict(command, ownerRepo);
    assert.equal(result.decision, "deny", command);
    assert.match(result.reason, /`owner-feature`/);
  }
});

for (const command of [
  "git push",
  "git push -u origin autonomy/fix-test",
  "git push --force-with-lease origin HEAD",
  "git push origin autonomy/fix-test:autonomy/fix-test",
  "git push origin --delete autonomy/old-try",
  "git branch",
  "git branch -a",
  "git branch --show-current",
  "git branch autonomy/next origin/main",
  "git branch -D autonomy/old-try",
  "git checkout -b autonomy/fix-sentry-123 origin/main",
  "git switch -c autonomy/improve-seo",
  "git checkout main",
  "git worktree add -b autonomy/fix-y ../wt origin/main",
  "gh pr merge 13 --squash",
  "gh pr comment 13 --body done",
  "gh pr create --fill",
  "gh pr view 12",
  "gh pr diff 12",
  "gh pr list --author @me",
  "gh api repos/owner/repo/pulls/12",
  "gh issue comment 4 --body hi",
]) {
  test(`allows \`${command}\``, async () => {
    assert.equal((await verdict(command)).decision, "allow");
  });
}
