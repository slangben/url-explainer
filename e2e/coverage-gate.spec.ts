import { test, expect } from "./fixtures";
import { exclusionViolations, hasRuntimeCode, thresholdViolations } from "./coverage/exclusions.mjs";

// The coverage Gate's rules (enforced by e2e/coverage/report.mjs).

const exclusions = { "global-error": { reason: "Can't be reached.", files: ["app/global-error.tsx"] } };
const exists = () => true;
const source = (code: string) => [{ path: "app/x.ts", source: code }];

test.describe("the coverage exclusions Gate", () => {
  test("accepts entries with a reason, used by a file or a comment", () => {
    const withComment = { ...exclusions, "old-browsers": { reason: "No such browser in the test image." } };
    expect(
      exclusionViolations(withComment, source("/* v8 ignore next -- coverage-exclusion: old-browsers */\nf();"), exists),
    ).toEqual([]);
  });

  test("fails an ignore comment that names no entry, or an unknown one", () => {
    expect(exclusionViolations(exclusions, source("a();\n/* v8 ignore next */\nf();"), exists)).toEqual([
      'app/x.ts:2: "v8 ignore next" names no coverage exclusion',
    ]);
    expect(exclusionViolations(exclusions, source("// c8 ignore start -- coverage-exclusion: nope"), exists)).toEqual([
      'app/x.ts:1: "nope" is not in exclusions.json',
    ]);
    for (const comment of ["/* v8 ignore start */", "// istanbul ignore else", "/* node:coverage disable */"]) {
      expect(exclusionViolations(exclusions, source(comment), exists)).toHaveLength(1);
    }
  });

  test("ignores other comments", () => {
    expect(exclusionViolations(exclusions, source("// see https://example.com/v8\n/* ignore me */"), exists)).toEqual([]);
  });

  test("fails an entry without a reason, with a missing file, or used by nothing", () => {
    expect(exclusionViolations({ a: { reason: " ", files: ["app/a.ts"] } }, [], exists)).toEqual([
      'exclusion "a" gives no reason',
    ]);
    expect(exclusionViolations(exclusions, [], () => false)).toEqual([
      'exclusion "global-error" lists app/global-error.tsx, which doesn\'t exist',
    ]);
    expect(exclusionViolations({ ...exclusions, unused: { reason: "Stale." } }, [], exists)).toEqual([
      'exclusion "unused" is used by no file and no comment',
    ]);
  });
});

test.describe("the coverage threshold", () => {
  const file = (sourcePath: string, covered: number) => ({
    sourcePath,
    summary: {
      lines: { total: 10, covered: 10 },
      branches: { total: 4, covered },
      functions: { total: 0, covered: 0 },
      statements: { total: 10, covered: 10 },
    },
  });

  test("passes only when every metric of every file is complete", () => {
    expect(thresholdViolations([file("app/a.ts", 4)])).toEqual([]);
    expect(thresholdViolations([file("app/a.ts", 4), file("app/b.ts", 3)])).toEqual(["app/b.ts: branches 3/4"]);
  });
});

test("a file of only types has no runtime code", () => {
  expect(hasRuntimeCode("export interface A { b: string }\nexport type C = A[];")).toBe(false);
  expect(hasRuntimeCode("import type { A } from './a';\nexport const b: A[] = [];")).toBe(true);
});
