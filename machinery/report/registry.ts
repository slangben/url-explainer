/**
 * Event registry changes: the analytics registry (app/lib/analytics.ts) on
 * `main` at the start of the week against `main` now. Renaming or removing an
 * event or path breaks its history in GoatCounter, so the report names each.
 */
import { execFileSync } from "node:child_process";

const REGISTRY = "app/lib/analytics.ts";

interface Registry {
  events: Map<string, string>;
  paths: Set<string>;
}

export function registryChanges(repo: string, since: Date): string {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const base = git("log", "-1", "--format=%H", `--before=${since.toISOString()}`, "origin/main");
  const at = (sha: string) => {
    try {
      return parse(git("show", `${sha}:${REGISTRY}`));
    } catch {
      return { events: new Map<string, string>(), paths: new Set<string>() };
    }
  };
  const before = base ? at(base) : { events: new Map<string, string>(), paths: new Set<string>() };
  const after = at("origin/main");

  const lines: string[] = [];
  for (const [key, name] of before.events) {
    const now = after.events.get(key);
    if (now === undefined) lines.push(`- Removed event: "${name}"`);
    else if (now !== name) lines.push(`- Renamed event: "${name}" → "${now}" (its history stays under the old name)`);
  }
  for (const [key, name] of after.events) if (!before.events.has(key)) lines.push(`- Added event: "${name}"`);
  for (const path of before.paths) if (!after.paths.has(path)) lines.push(`- Removed path: \`${path}\``);
  for (const path of after.paths) if (!before.paths.has(path)) lines.push(`- Added path: \`${path}\``);
  return lines.join("\n") || "No changes.";
}

function parse(source: string): Registry {
  const block = (name: string, open: string, close: string) => {
    const start = source.indexOf(`${name} = ${open}`);
    return start < 0 ? "" : source.slice(start, source.indexOf(close, start));
  };
  const events = new Map([...block("ANALYTICS_EVENTS", "{", "}").matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const paths = new Set([...block("ANALYTICS_PATHS", "[", "]").matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  return { events, paths };
}
