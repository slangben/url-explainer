/**
 * Usage-stop (PostToolBatch): ends the agent loop before its next model call
 * once the runner has seen Claude usage reach the limit. The runner passes the
 * path of the run's stop flag in AUTONOMY_STOP_FLAG and creates the file when
 * usage crosses it.
 */
import { existsSync, readFileSync } from "node:fs";

if (process.env.AUTONOMY_RUN === "1") {
  const flag = process.env.AUTONOMY_STOP_FLAG;
  if (flag && existsSync(flag)) {
    const usage = readFileSync(flag, "utf8").trim();
    process.stdout.write(
      JSON.stringify({
        continue: false,
        stopReason: `Claude usage reached ${usage || "the limit"}. Stop now: the runner ends this run, and the work resumes in a later run.`,
      }),
    );
  }
}
