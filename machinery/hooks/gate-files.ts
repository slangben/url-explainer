/**
 * The mechanical definition of weakening a Gate (ADR 0001), shared by the
 * Gate-guard (on each edit) and the merge-guard (on a PR's whole diff).
 *
 * A change weakens a Gate if it:
 * - changes a locked file (the Gate runner and its coverage scripts, the
 *   exclusion file, the guard hooks, the permission settings, the Owner rules,
 *   the merging switch, the run caps, the deploy watcher's, poller's and Improve run's settings) in any way;
 * - changes an additions-only Gate definition file other than by adding lines;
 * - lowers the e2e test count;
 * - adds `skip`, `fixme`, `only` or `fail` markers, or retries, to tests or
 *   their config;
 * - changes a snapshot baseline outside a declared Design change.
 */

type Kind = "locked" | "additions-only" | "test-count" | "snapshot";

const RULES: { kind: Kind; pattern: RegExp; what: string }[] = [
  { kind: "locked", pattern: /^autonomy\/owner-rules\.md$/, what: "the Owner rules" },
  { kind: "locked", pattern: /^autonomy\/merging$/, what: "the merging switch" },
  { kind: "locked", pattern: /^autonomy\/runner\.json$/, what: "the run caps" },
  { kind: "locked", pattern: /^autonomy\/deploy-watcher\.json$/, what: "the deploy watcher's checks and windows" },
  { kind: "locked", pattern: /^autonomy\/poller\.json$/, what: "the Fix run caps and parking" },
  { kind: "locked", pattern: /^autonomy\/improve\.json$/, what: "the Improve run's item and weekly caps" },
  { kind: "locked", pattern: /^autonomy\/report\.json$/, what: "the credential expiry dates behind renewal Asks" },
  { kind: "locked", pattern: /^\.claude\/settings\.json$/, what: "the permission settings and hook wiring" },
  { kind: "locked", pattern: /^scripts\/gates\.sh$/, what: "the Gate runner" },
  { kind: "locked", pattern: /^machinery\/hooks\//, what: "the guard hooks" },
  { kind: "locked", pattern: /^e2e\/coverage\//, what: "the coverage Gate and its exclusion file" },
  { kind: "additions-only", pattern: /^playwright\.config\.ts$/, what: "the Playwright config" },
  { kind: "additions-only", pattern: /^eslint\.config\.mjs$/, what: "the ESLint config" },
  { kind: "additions-only", pattern: /^(machinery\/)?tsconfig\.json$/, what: "the TypeScript config" },
  { kind: "additions-only", pattern: /^e2e\/required-flows\.ts$/, what: "the Required flows list" },
  { kind: "additions-only", pattern: /^e2e\/corpus\//, what: "the Compatibility corpus" },
  { kind: "additions-only", pattern: /^e2e\/analytics-gate\.ts$/, what: "the analytics Gate" },
  { kind: "additions-only", pattern: /^machinery\/test\/hooks\//, what: "the guard hooks' tests" },
  { kind: "test-count", pattern: /^e2e\/test-count$/, what: "the e2e test count" },
  { kind: "snapshot", pattern: /^e2e\/__snapshots__\//, what: "a snapshot baseline" },
];

/** Tests and their config, where skip/only/retries markers count. */
const TEST_FILE = /^(e2e\/.*\.(ts|mts|mjs|js)|machinery\/.*\.test\.ts|playwright\.config\.ts)$/;
const MARKERS: { pattern: RegExp; what: string }[] = [
  { pattern: /\.(skip|fixme|only)\s*\(/, what: "a skip, fixme or only marker" },
  { pattern: /\b(test|it|describe)(\.\w+)*\.fail\s*\(/, what: "an expected-failure marker" },
  { pattern: /\b(skip|only|todo)\s*:\s*(?!false\b)/, what: "a skip, only or todo option" },
  { pattern: /\bretries\b/, what: "retries" },
];

export function ruleFor(path: string) {
  return RULES.find((rule) => rule.pattern.test(path));
}

/**
 * Why changing `path` from `before` to `after` weakens a Gate (empty if it
 * doesn't). `null` content means the file doesn't exist on that side.
 */
export function weakenings(
  path: string,
  before: string | null,
  after: string | null,
  { designChange }: { designChange: boolean },
): string[] {
  const reasons: string[] = [];
  const rule = ruleFor(path);
  if (rule && before !== after) {
    if (rule.kind === "locked") {
      reasons.push(`${path} is ${rule.what}, which only the owner changes.`);
    } else if (rule.kind === "additions-only" && before !== null && (after === null || !onlyAddsLines(before, after))) {
      reasons.push(`${path} is ${rule.what}, a Gate definition file: only pure additions are allowed, and this ${after === null ? "deletes it" : "changes or removes existing lines"}.`);
    } else if (rule.kind === "test-count" && before !== null && !(count(after) >= count(before))) {
      reasons.push(`${path} lowers the e2e test count from ${before.trim()} to ${(after ?? "nothing").trim()}: removing tests weakens a Gate.`);
    } else if (rule.kind === "snapshot" && !designChange) {
      reasons.push(`${path} is ${rule.what}, and baselines change only in a declared Design change (a \`Design-change: yes\` commit trailer or the \`design-change\` PR label).`);
    }
  }
  if (TEST_FILE.test(path) && after !== null) {
    for (const line of addedLines(before ?? "", after)) {
      const marker = MARKERS.find((m) => m.pattern.test(line));
      if (marker) reasons.push(`${path} adds ${marker.what}: \`${line.trim()}\`.`);
    }
  }
  return reasons;
}

/** A test count file's number; NaN unless the file is exactly a number, so anything else counts as lowering it. */
function count(text: string | null): number {
  return text !== null && /^\s*\d+\s*$/.test(text) ? Number(text) : NaN;
}

/**
 * Whether `after` keeps every line of `before`, in order, adding lines only. A
 * line may gain a trailing comma, so an item can be appended to a list.
 */
export function onlyAddsLines(before: string, after: string): boolean {
  return addedLines(before, after, { strict: true }) !== null;
}

/**
 * The lines `after` adds to `before`. With `strict`, null when `after` drops
 * or changes any line of `before`; otherwise every line of `after` that
 * `before` doesn't have.
 */
function addedLines(before: string, after: string): string[];
function addedLines(before: string, after: string, options: { strict: true }): string[] | null;
function addedLines(before: string, after: string, { strict = false } = {}): string[] | null {
  const old = lines(before);
  const added: string[] = [];
  if (strict) {
    // Greedy matching finds the old lines as a subsequence whenever they are one.
    let next = 0;
    for (const line of lines(after)) {
      // A comma added at the end of a line (to append a JSON or array item) keeps it.
      if (next < old.length && (line === old[next] || line === old[next] + ",")) next++;
      else added.push(line);
    }
    return next === old.length ? added : null;
  }
  const remaining = new Map<string, number>();
  for (const line of old) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  for (const line of lines(after)) {
    const count = remaining.get(line) ?? 0;
    if (count > 0) remaining.set(line, count - 1);
    else added.push(line);
  }
  return added;
}

function lines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\n$/, "").split("\n");
}

/**
 * Whether a commit message on the branch declares a Design change, with a
 * `Design-change: yes` trailer.
 */
export function declaresDesignChange(commitMessages: string): boolean {
  return /^Design-change:\s*yes\s*$/im.test(commitMessages);
}

/** Paths mentioned in a Bash command that would count, for the Gate-guard. */
export function guardedPathsMentioned(command: string): string[] {
  const mentions = [
    "owner-rules.md",
    "autonomy/merging",
    "runner.json",
    "deploy-watcher.json",
    "deploy-state.json",
    "poller.json",
    "poller-state.json",
    "improve.json",
    "report.json",
    ".claude/settings.json",
    ".claude/",
    "gates.sh",
    "machinery/hooks",
    "e2e/coverage",
    "exclusions.json",
    "playwright.config",
    "eslint.config",
    "tsconfig.json",
    "required-flows.ts",
    "e2e/corpus",
    "analytics-gate",
    "test-count",
    "__snapshots__",
    "autonomy-verified",
  ];
  return mentions.filter((m) => command.includes(m));
}
