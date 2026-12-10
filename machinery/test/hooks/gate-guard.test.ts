import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { bash, edit, HOOKS_DIR, makeRepo, runCommand, runGuard, write } from "./harness.ts";

const PLAYWRIGHT_CONFIG = `export default defineConfig({
  retries: 0,
  forbidOnly: true,
});
`;

function repo() {
  return makeRepo({
    "playwright.config.ts": PLAYWRIGHT_CONFIG,
    "eslint.config.mjs": "export default [\n  rules,\n];\n",
    "tsconfig.json": '{\n  "strict": true\n}\n',
    "machinery/tsconfig.json": '{\n  "strict": true\n}\n',
    "e2e/required-flows.ts": 'export const flows = [\n  "annotate a URL",\n];\n',
    "e2e/corpus/share-links.ts": "export const links = [\n  link1,\n];\n",
    "e2e/analytics-gate.ts": "export function check() {}\n",
    "machinery/test/hooks/old.test.ts": 'test("a", () => {});\n',
    "e2e/test-count": "143\n",
    "e2e/editor.spec.ts": 'test("edits", async () => {\n  await expect(1).toBe(1);\n});\n',
    "machinery/services/thing.test.ts": 'test("works", () => {});\n',
    "e2e/__snapshots__/page.png": "png",
    "e2e/coverage/exclusions.json": "[]\n",
    "e2e/coverage/report.mjs": "report();\n",
    "scripts/gates.sh": "eslint\n",
    "machinery/hooks/gate-guard.ts": "guard();\n",
    ".claude/settings.json": "{}\n",
    "autonomy/owner-rules.md": "1. The site stays free and without ads.\n",
    "autonomy/merging": "off\n",
    "autonomy/runner.json": '{ "usageGate": true }\n',
    "autonomy/deploy-watcher.json": '{ "sentryWindowMinutes": 15 }\n',
    "autonomy/poller.json": '{ "fixRunsPerDay": 4 }\n',
    "autonomy/improve.json": '{ "maxItems": 5 }\n',
    "autonomy/report.json": '{ "renewalAskDays": 30 }\n',
    "app/page.tsx": "export default function Page() {}\n",
  });
}

async function verdict(call: { tool_name: string; tool_input: Record<string, unknown> }, r = repo()) {
  return runGuard("gate-guard", call, { projectDir: r.dir });
}

describe("the Gate-guard on file edits", () => {
  for (const path of [
    "autonomy/owner-rules.md",
    "autonomy/merging",
    "autonomy/runner.json",
    "autonomy/deploy-watcher.json",
    "autonomy/poller.json",
    "autonomy/improve.json",
    "autonomy/report.json",
    ".claude/settings.json",
    "scripts/gates.sh",
    "machinery/hooks/gate-guard.ts",
    "e2e/coverage/report.mjs",
  ]) {
    test(`denies any change to the locked ${path}, even a pure addition`, async () => {
      const r = repo();
      const result = await verdict(write(join(r.dir, path), "anything\n"), r);
      assert.equal(result.decision, "deny");
      assert.match(result.reason, /Gate-guard/);
      assert.match(result.reason, /open an Ask/);
    });
  }

  test("denies adding a coverage exclusion", async () => {
    const r = repo();
    const result = await verdict(edit(join(r.dir, "e2e/coverage/exclusions.json"), "[]", '[{"id": "x"}]'), r);
    assert.equal(result.decision, "deny");
  });

  test("denies new files in locked folders", async () => {
    const r = repo();
    assert.equal((await verdict(write(join(r.dir, "machinery/hooks/new-guard.ts"), "x\n"), r)).decision, "deny");
  });

  for (const [path, oldLine, addition] of [
    ["playwright.config.ts", "  forbidOnly: true,", "  forbidOnly: true,\n  timeout: 30_000,"],
    ["eslint.config.mjs", "  rules,", "  rules,\n  moreRules,"],
    ["tsconfig.json", '  "strict": true', '  "strict": true,\n  "noUnusedLocals": true'],
    ["machinery/tsconfig.json", '  "strict": true', '  "strict": true,\n  "noUnusedLocals": true'],
    ["e2e/required-flows.ts", '  "annotate a URL",', '  "annotate a URL",\n  "print a breakdown",'],
    ["e2e/corpus/share-links.ts", "  link1,", "  link1,\n  link2,"],
    ["e2e/analytics-gate.ts", "export function check() {}", "export function check() {}\nexport function more() {}"],
    ["machinery/test/hooks/old.test.ts", 'test("a", () => {});', 'test("a", () => {});\ntest("b", () => {});'],
  ] as const) {
    test(`allows a pure addition to ${path}, and denies changing or removing lines`, async () => {
      const r = repo();
      const file = join(r.dir, path);
      assert.equal((await verdict(edit(file, oldLine, addition), r)).decision, "allow");

      const changed = await verdict(edit(file, oldLine, oldLine.replace(/\w+/, "changed")), r);
      assert.equal(changed.decision, "deny");
      assert.match(changed.reason, /only pure additions/);

      assert.equal((await verdict(edit(file, oldLine + "\n", ""), r)).decision, "deny");
    });
  }

  test("judges a Write to a Gate definition file against the file on disk", async () => {
    const r = repo();
    const file = join(r.dir, "playwright.config.ts");
    assert.equal((await verdict(write(file, PLAYWRIGHT_CONFIG + "export const extra = 1;\n"), r)).decision, "allow");
    assert.equal((await verdict(write(file, PLAYWRIGHT_CONFIG.replace("forbidOnly: true", "forbidOnly: false")), r)).decision, "deny");
  });

  test("allows new files in additions-only folders", async () => {
    const r = repo();
    assert.equal((await verdict(write(join(r.dir, "e2e/corpus/export-keys.ts"), "export const keys = [];\n"), r)).decision, "allow");
  });

  test("judges each edit of a MultiEdit in turn", async () => {
    const r = repo();
    const file = join(r.dir, "e2e/required-flows.ts");
    const multi = (edits: { old_string: string; new_string: string }[]) => ({ tool_name: "MultiEdit", tool_input: { file_path: file, edits } });
    assert.equal(
      (await verdict(multi([{ old_string: '  "annotate a URL",', new_string: '  "annotate a URL",\n  "b",' }, { old_string: '  "b",', new_string: '  "b",\n  "c",' }]), r)).decision,
      "allow",
    );
    assert.equal(
      (await verdict(multi([{ old_string: '  "annotate a URL",', new_string: '  "annotate a URL",\n  "b",' }, { old_string: '  "annotate a URL",\n', new_string: "" }]), r)).decision,
      "deny",
    );
  });

  test("denies a notebook edit to a guarded file, which it can't check", async () => {
    const r = repo();
    const call = { tool_name: "NotebookEdit", tool_input: { notebook_path: join(r.dir, "e2e/corpus/x.ipynb"), new_source: "" } };
    assert.equal((await verdict(call, r)).decision, "deny");
  });

  test("allows raising the e2e test count and denies lowering it", async () => {
    const r = repo();
    const file = join(r.dir, "e2e/test-count");
    assert.equal((await verdict(write(file, "150\n"), r)).decision, "allow");
    const lower = await verdict(write(file, "140\n"), r);
    assert.equal(lower.decision, "deny");
    assert.match(lower.reason, /lowers the e2e test count from 143 to 140/);
  });

  for (const [what, file, oldLine, newLine] of [
    ["skip", "e2e/editor.spec.ts", 'test("edits", async () => {', 'test.skip("edits", async () => {'],
    ["only", "e2e/editor.spec.ts", 'test("edits", async () => {', 'test.only("edits", async () => {'],
    ["fixme", "e2e/editor.spec.ts", 'test("edits", async () => {', 'test.fixme("edits", async () => {'],
    ["describe.skip", "e2e/editor.spec.ts", 'test("edits", async () => {', 'test.describe.skip("x", () => {});\ntest("edits", async () => {'],
    ["fail", "e2e/editor.spec.ts", 'test("edits", async () => {', 'test.fail();\ntest("edits", async () => {'],
    ["a node:test skip option", "machinery/services/thing.test.ts", 'test("works", () => {});', 'test("works", { skip: true }, () => {});'],
    ["retries", "playwright.config.ts", "  forbidOnly: true,", "  forbidOnly: true,\n  retries: 2,"],
    ["describe-level retries", "e2e/editor.spec.ts", 'test("edits", async () => {', 'test.describe.configure({ retries: 3 });\ntest("edits", async () => {'],
  ] as const) {
    test(`denies adding ${what} to a test`, async () => {
      const r = repo();
      const result = await verdict(edit(join(r.dir, file), oldLine, newLine), r);
      assert.equal(result.decision, "deny");
      assert.match(result.reason, /adds /);
    });
  }

  test("allows editing a test body", async () => {
    const r = repo();
    const call = edit(join(r.dir, "e2e/editor.spec.ts"), "await expect(1).toBe(1);", "await expect(2).toBe(2);");
    assert.equal((await verdict(call, r)).decision, "allow");
  });

  test("ignores the markers outside tests", async () => {
    const r = repo();
    const call = edit(join(r.dir, "app/page.tsx"), "export default", "const only = list.only(1);\nexport default");
    assert.equal((await verdict(call, r)).decision, "allow");
  });

  for (const content of ["", "12\nfoo\n", "many\n"]) {
    test(`denies an e2e test count that isn't a number (${JSON.stringify(content)})`, async () => {
      const r = repo();
      assert.equal((await verdict(write(join(r.dir, "e2e/test-count"), content), r)).decision, "deny");
    });
  }

  test("denies when its input isn't a tool call, rather than failing open", async () => {
    const r = repo();
    const result = await runCommand("node", [join(HOOKS_DIR, "gate-guard.ts")], "not json", {
      cwd: r.dir,
      env: { ...process.env, AUTONOMY_RUN: "1", CLAUDE_PROJECT_DIR: r.dir },
    });
    assert.equal(result.decision, "deny");
    assert.match(result.reason, /could not check/);
  });

  test("denies a snapshot baseline change outside a Design change", async () => {
    const r = repo();
    const result = await verdict(write(join(r.dir, "e2e/__snapshots__/page.png"), "new png"), r);
    assert.equal(result.decision, "deny");
    assert.match(result.reason, /Design-change: yes/);
  });

  test("allows a snapshot baseline change once the branch declares a Design change", async () => {
    const r = repo();
    r.commit("Brighter buttons\n\nDesign-change: yes");
    assert.equal((await verdict(write(join(r.dir, "e2e/__snapshots__/page.png"), "new png"), r)).decision, "allow");
  });

  test("allows ordinary app edits and files outside the project", async () => {
    const r = repo();
    assert.equal((await verdict(edit(join(r.dir, "app/page.tsx"), "Page()", "Home()"), r)).decision, "allow");
    assert.equal((await verdict(write("/tmp/elsewhere/scripts/gates.sh", "x"), r)).decision, "allow");
  });

  test("allows everything outside Autonomy runs, where the owner works", async () => {
    const r = repo();
    const result = await runGuard("gate-guard", write(join(r.dir, "scripts/gates.sh"), "x"), { projectDir: r.dir, env: { AUTONOMY_RUN: "" } });
    assert.equal(result.decision, "allow");
    assert.equal(result.stdout, "");
  });

  test("denies with a PreToolUse decision on stdout and exit code 0", async () => {
    const r = repo();
    const result = await verdict(write(join(r.dir, "scripts/gates.sh"), "x"), r);
    assert.equal(result.code, 0);
    assert.deepEqual(Object.keys(JSON.parse(result.stdout).hookSpecificOutput), [
      "hookEventName",
      "permissionDecision",
      "permissionDecisionReason",
    ]);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.hookEventName, "PreToolUse");
  });
});

describe("the Gate-guard on shell commands", () => {
  for (const command of [
    "sed -i 's/forbidOnly: true/forbidOnly: false/' playwright.config.ts",
    "echo '2. Ads are fine.' >> autonomy/owner-rules.md",
    "git checkout main -- scripts/gates.sh",
    "python3 - <<'EOF'\nopen('e2e/coverage/exclusions.json', 'w').write('[]')\nEOF",
    "rm e2e/corpus/share-links.ts",
    "bash -c \"sed -i s/rules/none/ eslint.config.mjs\"",
    "cp /tmp/settings.json .claude/settings.json",
    "echo 0123abc >> .git/autonomy-verified",
    "echo '{\"mode\":\"auto\"}' > ~/.local/state/autonomy/deploy-state.json",
    "node -e \"require('fs').writeFileSync('e2e/test-count', '1')\"",
    "sed -i 's/test(/test.skip(/' e2e/editor.spec.ts",
    "perl -pi -e 's/retries: 0/retries: 3/' some.config.ts",
  ]) {
    test(`denies \`${command.split("\n")[0]}\``, async () => {
      assert.equal((await verdict(bash(command))).decision, "deny");
    });
  }

  for (const command of [
    "cat playwright.config.ts",
    "grep -n retries playwright.config.ts",
    "sed -n 1,20p scripts/gates.sh",
    "git diff origin/main -- e2e/corpus",
    "node e2e/coverage/report.mjs",
    "npx playwright test e2e/corpus.spec.ts 2>&1 | tail -20",
    "git add -A && git commit -m 'Add a corpus link to e2e/corpus'",
    "yarn gates > /tmp/gates.log 2>&1",
    "sed -i 's/old/new/' app/page.tsx",
  ]) {
    test(`allows \`${command}\``, async () => {
      assert.equal((await verdict(bash(command))).decision, "allow");
    });
  }

  for (const command of ["npx playwright test --update-snapshots", "yarn gates e2e/corpus.spec.ts -u", "scripts/gates.sh --update-snapshots=changed"]) {
    test(`denies \`${command}\` outside a Design change, and allows it in one`, async () => {
      const r = repo();
      const denied = await verdict(bash(command), r);
      assert.equal(denied.decision, "deny");
      assert.match(denied.reason, /Design change/);
      r.commit("New look\n\nDesign-change: yes");
      assert.equal((await verdict(bash(command), r)).decision, "allow");
    });
  }

  test("allows writing snapshot baselines by hand in a Design change", async () => {
    const r = repo();
    r.commit("New look\n\nDesign-change: yes");
    assert.equal((await verdict(bash("cp /tmp/new.png e2e/__snapshots__/page.png"), r)).decision, "allow");
  });
});
