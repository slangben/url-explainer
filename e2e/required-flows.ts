// The Required flows: user journeys that must always have a passing e2e test.
// Removing, renaming or skipping one weakens a Gate, which makes it an Ask.
//
// Each flow's test is titled with `requiredFlow(name)`, which gives
// "Required flow: <name>" and catches misspelt names at compile time. The Required flows reporter fails a full Gate run
// when any flow below lacks a passing test with that title.

export const REQUIRED_FLOWS = [
  "annotate a URL",
  "save it to the Library",
  "folders: create, nest, move",
  "Export key out and back in",
  "create a Share link and open it",
  "copy button",
  "theme toggle",
  "a malformed Share link shows the fallback",
  "IndexedDB unavailable is handled",
] as const;

export type RequiredFlow = (typeof REQUIRED_FLOWS)[number];

export const REQUIRED_FLOW_PREFIX = "Required flow: ";

/** The title of a Required flow's e2e test: `test(requiredFlow("theme toggle"), …)`. */
export function requiredFlow(name: RequiredFlow): string {
  return `${REQUIRED_FLOW_PREFIX}${name}`;
}

/** One finished test, as the reporter sees it. */
export interface FinishedTest {
  title: string;
  /** Playwright's result status: passed, failed, timedOut, skipped, interrupted. */
  status: string;
  /** Whether the test was expected to pass (false for test.fail()). */
  expectedToPass: boolean;
  retries: number;
}

/** Why each Required flow without a passing, retry-free test fails the Gate. */
export function requiredFlowViolations(tests: FinishedTest[]): string[] {
  const violations: string[] = [];
  for (const flow of REQUIRED_FLOWS) {
    const title = `${REQUIRED_FLOW_PREFIX}${flow}`;
    const matches = tests.filter((t) => t.title === title);
    if (matches.length === 0) {
      violations.push(`"${flow}" has no test titled "${title}"`);
    } else if (!matches.some((t) => t.status === "passed" && t.expectedToPass)) {
      violations.push(`"${flow}" has no passing test (${matches.map((t) => t.status).join(", ")})`);
    } else if (matches.some((t) => t.retries !== 0)) {
      violations.push(`"${flow}" must run with zero retries`);
    }
  }
  return violations;
}
