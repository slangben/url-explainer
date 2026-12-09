/**
 * The deploy watcher's state, in deploy-state.json in the state directory.
 * The merge-guard reads it too: no merging while the newest commit on `main`
 * hasn't been judged, or while the watcher is stuck.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface DeployState {
  last_good_deploy_id: string | null;
  last_good_sha: string | null;
  /** auto: Netlify publishes each build. locked: rolled back, publishing frozen. stuck: a rollback failed; the watcher does nothing until the owner resets it. */
  mode: "auto" | "locked" | "stuck";
  /** The newest commit on `main` the watcher has finished judging. */
  last_judged_sha: string | null;
}

export const DEPLOY_STATE_FILE = "deploy-state.json";

export function readDeployState(stateDir: string): DeployState | null {
  const file = join(stateDir, DEPLOY_STATE_FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as DeployState) : null;
}

export function writeDeployState(stateDir: string, state: DeployState): void {
  mkdirSync(stateDir, { recursive: true });
  const file = join(stateDir, DEPLOY_STATE_FILE);
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2) + "\n");
  renameSync(`${file}.tmp`, file);
}
