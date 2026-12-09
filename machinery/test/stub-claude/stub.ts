/** The stub `claude` process: plays the next run of its script. See index.ts. */
import { execSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { nextRun } from "./index.ts";

const dir = process.env.STUB_CLAUDE_DIR;
if (!dir) {
  process.stderr.write("stub claude: STUB_CLAUDE_DIR is not set; use scriptClaude()\n");
  process.exit(2);
}

process.on("SIGTERM", () => process.exit(143));

const run = nextRun(dir, { args: process.argv.slice(2), cwd: process.cwd(), env: { ...process.env } });

for (const step of run) {
  if ("emit" in step) process.stdout.write(JSON.stringify(step.emit) + "\n");
  else if ("stderr" in step) process.stderr.write(step.stderr);
  else if ("sleep" in step) await sleep(step.sleep);
  else if ("capture" in step) {
    const output = execSync(step.capture, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    process.stdout.write(JSON.stringify({ type: "stub_capture", command: step.capture, output }) + "\n");
  }
  else process.exit(step.exit);
}
