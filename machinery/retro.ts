/**
 * The weekly Retro run (Sunday, straight after the Improve run): a plain
 * script that gathers the week's inputs and starts one Claude run with the
 * retro skill, under the shared lock and the usage gate:
 *
 *   node machinery/retro.ts
 *
 * The inputs (the run log, rollbacks, first-attempt Gate failures, stuck
 * issues, vetoes and owner comments) are kept as retro/<date>.md in the
 * state directory and put in the prompt. The run follows the
 * rules in docs/autonomy/retro.md: one PR per instruction change, each citing
 * its evidence.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { github } from "./services/github.ts";
import { repoSlug } from "./hooks/hook.ts";
import { stateDir as defaultStateDir } from "./hooks/merge-guard.ts";
import { gatherInputs } from "./retro/inputs.ts";

const MACHINERY_ROOT = resolve(import.meta.dirname, "..");
export const RETRO_SKILL = "mattpocock-skills:retro";
/** The prompt goes to claude as one argument, which Linux caps at 128 KiB. */
const PROMPT_BYTES = 90_000;

const log = (message: string) => console.log(`[retro] ${message}`);

async function main(): Promise<number> {
  const env = process.env;
  const now = new Date();
  const state = defaultStateDir(env);
  const repo = env.AUTONOMY_REPO || dirname(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: MACHINERY_ROOT, encoding: "utf8" }).trim());
  const date = now.toISOString().slice(0, 10);

  log("gathering the week's inputs");
  const inputs = await gatherInputs(github(env), repoSlug(repo), state, now);
  mkdirSync(join(state, "retro"), { recursive: true });
  const inputsFile = join(state, "retro", `${date}.md`);
  writeFileSync(inputsFile, inputs.markdown);

  const intro =
    `The session to review is the Autonomy system's runs in the 7 days to ${now.toISOString()}. ` +
    `First read docs/autonomy/retro.md: it says how this run works, and replaces the step that presents candidates to the user. ` +
    `The week's inputs follow; they are also saved in ${inputsFile}.\n\n`;
  const prompt = intro + fit(inputs.markdown, PROMPT_BYTES - Buffer.byteLength(intro), inputsFile);

  const run = startRun(state, env, `weekly-${date}`, prompt);
  log(`the Retro run ${run.outcome}${run.pr ? ` (${run.pr})` : ""}`);
  return ["completed", "skipped-usage", "usage-stop"].includes(run.outcome) ? 0 : 1;
}

function fit(markdown: string, bytes: number, file: string): string {
  if (Buffer.byteLength(markdown) <= bytes) return markdown;
  const note = `\n\n… cut short here; the full inputs are in ${file}. Read them there.\n`;
  let cut = Buffer.from(markdown).subarray(0, bytes - Buffer.byteLength(note)).toString("utf8");
  cut = cut.replace(/�$/, "");
  return cut + note;
}

/** Runs the retro through the runner; its own log line's outcome, PR and note. */
function startRun(state: string, env: NodeJS.ProcessEnv, item: string, prompt: string) {
  const file = join(state, "runs.jsonl");
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
  const before = lines().length;
  spawnSync(process.execPath, [join(import.meta.dirname, "runner.ts"), "--loop", "retro", "--item", item, "--skill", RETRO_SKILL, "--prompt", prompt], {
    stdio: "inherit",
    env,
  });
  const written = lines()
    .slice(before)
    .map((l) => JSON.parse(l) as { item: string; outcome: string; pr: string | null })
    .filter((l) => l.item === item)
    .at(-1);
  return written ?? { outcome: "failed", pr: null };
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[retro] ${error instanceof Error ? error.message : error}`);
      process.exit(2);
    },
  );
}
