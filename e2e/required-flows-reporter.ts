// The Required flows Gate: fails the run when a Required flow lacks a passing
// test. Enforced only on full runs (REQUIRED_FLOWS_GATE=1, set by the Gate
// runner when no test filter is given), since a filtered run leaves flows out.

import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { FinishedTest, requiredFlowViolations } from "./required-flows";

export default class RequiredFlowsReporter implements Reporter {
  private tests = new Map<TestCase, FinishedTest>();

  onTestEnd(test: TestCase, result: TestResult) {
    // The last result of a test counts.
    this.tests.set(test, {
      title: test.title,
      status: result.status,
      expectedToPass: test.expectedStatus === "passed",
      retries: test.retries,
    });
  }

  async onEnd(result: FullResult) {
    if (process.env.REQUIRED_FLOWS_GATE !== "1") return;
    const violations = requiredFlowViolations([...this.tests.values()]);
    if (violations.length === 0) return;
    console.error(`\nRequired flows Gate failed:\n${violations.map((v) => `  - ${v}`).join("\n")}\n`);
    if (result.status === "passed") return { status: "failed" as const };
  }
}
