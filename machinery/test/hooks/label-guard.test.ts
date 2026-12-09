import { test } from "node:test";
import assert from "node:assert/strict";
import { bash, makeRepo, runGuard } from "./harness.ts";

const repo = makeRepo({ "README.md": "x\n" });
const verdict = (command: string) => runGuard("label-guard", bash(command), { projectDir: repo.dir });

for (const command of [
  "gh issue edit 5 --add-label autonomy:vetoed",
  "gh issue edit 5 --add-label 'autonomy:idea,autonomy:vetoed'",
  "gh pr edit 9 --add-label autonomy:vetoed",
  "gh issue edit 5 --remove-label autonomy:vetoed",
  "gh issue create --title Idea --body x --label autonomy:vetoed",
  "gh label delete autonomy:vetoed --yes",
  "gh label edit autonomy:vetoed --name autonomy:ok",
  "gh api -X POST repos/owner/repo/issues/5/labels -f 'labels[]=autonomy:vetoed'",
  "gh api repos/owner/repo/issues/5/labels -f 'labels[]=autonomy:vetoed'",
  "gh api --method DELETE repos/owner/repo/issues/5/labels/autonomy%3Avetoed",
  "echo ok && gh issue edit 5 --add-label autonomy:vetoed",
]) {
  test(`denies \`${command}\``, async () => {
    const result = await verdict(command);
    assert.equal(result.decision, "deny");
    assert.match(result.reason, /owner's veto/);
  });
}

for (const command of [
  "gh issue list --label autonomy:vetoed --state all",
  "gh search issues label:autonomy:vetoed",
  "gh api repos/owner/repo/issues?labels=autonomy:vetoed",
  "gh issue view 5 --json labels",
  "gh issue edit 5 --add-label autonomy:idea",
  "gh issue create --title Ask --body x --label autonomy:ask",
]) {
  test(`allows \`${command}\``, async () => {
    assert.equal((await verdict(command)).decision, "allow");
  });
}
