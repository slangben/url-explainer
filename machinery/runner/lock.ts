/**
 * The shared lock: only one Claude run at a time, with Fix runs ahead of all
 * others. Built on flock(1), held by a child process, so a lock is released
 * whenever its holder dies, however it dies.
 *
 * Two lock files in the state directory:
 * - `run.lock`, held exclusively by the run in progress;
 * - `fix-pending.lock`, held shared by every Fix run from the moment it
 *   starts waiting. Any other run that gets `run.lock` checks it, and if a
 *   Fix run is waiting, hands `run.lock` back and tries again later.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface Lock {
  release(): Promise<void>;
}

/** Take an flock on `file`; null if `wait` is false and it is held elsewhere. */
export function flock(file: string, { shared = false, wait = true } = {}): Promise<Lock | null> {
  const child = spawn("flock", [shared ? "-s" : "-x", ...(wait ? [] : ["-n"]), file, "sh", "-c", "echo locked; exec cat"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve(null));
    child.stdout.once("data", () =>
      resolve({
        release: () =>
          new Promise((done) => {
            if (child.exitCode !== null) return done();
            child.once("exit", () => done());
            child.stdin.end();
          }),
      }),
    );
  });
}

export async function acquireRunLock(stateDir: string, loop: string, { pollMs = 1000 } = {}): Promise<Lock> {
  mkdirSync(stateDir, { recursive: true });
  const runFile = join(stateDir, "run.lock");
  const fixPendingFile = join(stateDir, "fix-pending.lock");

  if (loop === "fix") {
    const pending = (await flock(fixPendingFile, { shared: true }))!;
    const run = (await flock(runFile))!;
    return {
      async release() {
        await run.release();
        await pending.release();
      },
    };
  }

  for (;;) {
    const run = (await flock(runFile))!;
    const noFixWaiting = await flock(fixPendingFile, { wait: false });
    if (noFixWaiting) {
      await noFixWaiting.release();
      return run;
    }
    await run.release();
    await sleep(pollMs);
  }
}
