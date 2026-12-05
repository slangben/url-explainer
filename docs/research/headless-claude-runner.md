# Research: running Claude Code headless on the home server

Question: how should the Autonomy system run Claude Code unattended on this always-on Ubuntu server (systemd), from this repo, on the owner's Claude subscription and `gh` login, for hourly Self-fixing, daily Self-improving and the Weekly report, each run opening and merging its own PR (ADR 0001), using the Matt Pocock skills plugin?

Researched 2026-12-05 against Claude Code **2.1.337** (`claude --version` on this server) and systemd **255** (`systemctl --version`). Claude Code changes fast; several behaviours below are tied to a minimum version, noted inline.

Source key:

- **[headless]** https://code.claude.com/docs/en/headless
- **[cli]** https://code.claude.com/docs/en/cli-reference
- **[perm]** https://code.claude.com/docs/en/permissions
- **[modes]** https://code.claude.com/docs/en/permission-modes
- **[automode]** https://code.claude.com/docs/en/auto-mode-config
- **[skills]** https://code.claude.com/docs/en/skills
- **[auth]** https://code.claude.com/docs/en/authentication
- **[hooks]** https://code.claude.com/docs/en/hooks
- **[sched]** https://code.claude.com/docs/en/scheduled-tasks
- **[desktop]** https://code.claude.com/docs/en/desktop-scheduled-tasks
- **[routines]** https://code.claude.com/docs/en/routines
- **[sdk]** https://code.claude.com/docs/en/agent-sdk/overview
- **[gha]** https://code.claude.com/docs/en/github-actions
- **[help]** local `claude --help` (2.1.337)
- **[plugin]** `~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/.agents/invocation.md` and the skills' `SKILL.md` frontmatter
- **[man:X]** local man page X (systemd 255, util-linux)
- **[local]** read-only inspection of this server (commands named inline)

---

## 1. Non-interactive runs: `claude -p`

### Core behaviour

- `claude -p "<prompt>"` runs non-interactively and exits; exit code 0 on success, non-zero on failure. Invalid flags go to stderr before the run; failures inside the run (e.g. missing auth) are printed as the result on stdout. [headless]
- `-p` skips the workspace trust dialog, and settings files that fail validation are **silently ignored** in this mode. [help] Validate the settings JSON in the wrapper (e.g. `jq empty`) before launching.
- Without `--bare`, `-p` loads hooks, skills, plugins, CLAUDE.md, MCP servers etc. exactly like an interactive session. [headless]
- `--bare` skips hooks, skills auto-discovery, plugin sync and CLAUDE.md, and **never reads OAuth credentials or `CLAUDE_CODE_OAUTH_TOKEN`** (needs `ANTHROPIC_API_KEY`/`apiKeyHelper`). [headless] [auth] [help] → **Do not use `--bare`**: we need subscription auth, the plugin's skills and guardrail hooks.

### Flags that matter for this runner

| Flag | What it does | Source |
| - | - | - |
| `--output-format text\|json\|stream-json` | `json` gives one object with `result`, `session_id`, `total_cost_usd`, usage; `stream-json` is NDJSON events (needs `--verbose`). | [headless] |
| `--max-turns N` | Limit agentic turns, print mode only, no limit by default. Documented in [cli] and [gha], but **not listed in local `claude --help`** for 2.1.337 [help]; verify it is accepted before relying on it. | [cli] |
| `--max-budget-usd X` | Stops the run when *estimated* spend reaches X; client-side estimate, spend can overshoot. | [cli] |
| `--permission-mode <m>` | `acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk`, `plan`. | [help] |
| `--permission-prompts none` | In print mode, anything that would prompt is denied instead of waiting; removes `AskUserQuestion`. v2.1.259+. | [headless] [cli] |
| `--allowedTools` / `--disallowedTools` | Permission-rule syntax, e.g. `"Bash(git diff *)"`. | [headless] [help] |
| `--tools` | Restrict which built-in tools exist at all. | [help] |
| `--settings <file-or-json>` | Extra settings layer for this run. Files passed via `--settings` are themselves protected paths. | [help] [modes] |
| `--setting-sources user,project,local` | Choose which settings files load. | [cli] |
| `--append-system-prompt[-file]` | Append to (not replace) the default system prompt. | [cli] |
| `--model`, `--fallback-model a,b` | Pick model; fallback chain when the main model is busy/unavailable. | [cli] |
| `--resume <id>`, `--continue`, `--session-id <uuid>`, `--fork-session` | Resume a specific session (works from any directory, or pass the `.jsonl` path). | [headless] [help] |
| `--no-session-persistence` | Don't save the session (can't resume). | [cli] |
| `-w, --worktree [name]` | Create a git worktree for the session. | [help] |

Other run-time facts:

- With `-p` and no permission mode set, runs start in **Manual (`default`) mode** since v2.1.302: calls needing approval are denied unless an allow rule, hook or prompt tool approves them. [headless] [modes]
- SIGTERM → exit code **143**, the in-progress turn is left unfinished, running Bash process trees are killed, then `SessionEnd` hooks run. Send SIGINT first if you want the turn to end cleanly. [headless]
- After the final turn, a `-p` run waits up to 10 min (default) for background work Claude started (background subagents, Monitor watches); `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` changes the cap. `BASH_DEFAULT_TIMEOUT_MS` raises the default Bash command timeout. [headless]
- Session resume is unnecessary for this design: each loop iteration is an independent task. Capture `session_id` from `--output-format json` purely for audit/debugging (`claude -r <id>` later). [headless]

### Permission modes for unattended runs

| Mode | Unattended behaviour | Source |
| - | - | - |
| `default` (Manual) | Denies anything needing approval unless allowed. | [modes] |
| `dontAsk` | Auto-**denies** everything that would prompt; allow rules, read-only commands and in-workdir reads still run. Protected-path writes (`.git`, `.claude`, `.husky`, `.mcp.json`, …) are **denied**. | [modes] [headless] |
| `acceptEdits` | File edits + `mkdir/mv/cp` auto-approved; other shell commands still need allow rules. | [headless] |
| `auto` | Classifier reviews actions. Broad allow rules (`Bash(*)`) are dropped; narrow ones stay. **By default it blocks "Merging a pull request no human has approved, approving Claude's own pull request, or disabling CI checks."** Pushing to any branch of the working repo, including the default branch, is allowed. In `-p` without a prompt tool, repeated blocks (3 in a row / 20 total) just skip the action; the run continues. | [modes] |
| `bypassPermissions` | Everything runs, including protected-path writes; allow rules ignored, deny rules still apply. Docs: only for isolated containers/VMs without internet. | [modes] |

`auto`'s default block on self-merging conflicts with ADR 0001. It can be relaxed with an `autoMode.allow` entry (prose rule; `allow` overrides `soft_deny`, not `hard_deny`), but the classifier only reads `autoMode` from `~/.claude/settings.json`, managed settings or `--settings`, **never from the repo's `.claude/settings*.json`**. [automode] Which tier the merge rule is in is not stated on the page; check with `claude auto-mode defaults` before relying on it. [automode]

`dontAsk` with an explicit allowlist is deterministic, needs no classifier, and makes protected paths (incl. `.claude/` and `.husky/`) un-writable by the agent's file tools. That fits a "Gates are load-bearing" system better.

### Permission rules (settings.json)

- Rules are evaluated **deny → ask → allow**; first match wins; specificity doesn't matter. A deny at any level (managed, CLI, project, user) can't be overridden. [perm]
- Bash rules match the whole command with `*` wildcards; compound commands (`&&`, `||`, `;`, `|`, …) need *every* subcommand allowed, while deny/ask match *any* subcommand, even inside `$(…)`. `Bash(git diff *)` (space before `*`) matches `git diff` with/without args but not `git diff-index`. [perm] [headless]
- A Bash deny rule is **not a security boundary**: it doesn't match the same program by path or inside `sh -c`. Use sandboxing or a PreToolUse hook for anything that must hold. [perm]
- `Edit(path)`/`Read(path)` use gitignore patterns; `Edit(/src/**)` in project settings anchors at the primary working directory (in a worktree session, that worktree). `Write(...)` path rules don't match — write `Edit(...)`. [perm]
- **Project `permissions.allow` rules apply in `-p` only if the folder's workspace trust was accepted**; otherwise they're ignored with a stderr warning. Trust is keyed on the main checkout's root, also for worktrees. Deny/ask rules always apply. [perm] On this server `~/.claude.json` already has `hasTrustDialogAccepted: true` for `/home/steflix/url-explainer`. [local: `jq` on `~/.claude.json`]
- `permissions.denyInsteadOfPrompting: true` (user/managed settings) is the persistent equivalent of `--permission-prompts none`. [headless] [perm]

Sketch of a runner-owned settings file (kept **outside** the repo, passed with `--settings`, so the agent can't edit it: files passed via `--settings` are protected paths [modes]):

```json
{
  "permissions": {
    "defaultMode": "dontAsk",
    "denyInsteadOfPrompting": true,
    "allow": [
      "Edit(/app/**)", "Edit(/e2e/**)", "Edit(/docs/**)", "Edit(/GLOSSARY.md)", "Edit(/package.json)", "Edit(/yarn.lock)",
      "Bash(yarn *)", "Bash(npx tsc *)", "Bash(npx playwright *)",
      "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git add *)", "Bash(git commit *)",
      "Bash(git switch *)", "Bash(git checkout -b *)", "Bash(git push -u origin *)", "Bash(git fetch *)",
      "Bash(gh pr create *)", "Bash(gh pr view *)", "Bash(gh pr checks *)", "Bash(gh pr merge *)",
      "Bash(gh issue *)", "Bash(gh run *)", "Skill"
    ],
    "deny": [
      "Bash(git push --force *)", "Bash(git push -f *)", "Bash(git push origin main *)",
      "Bash(gh repo delete *)", "Bash(gh secret *)", "Bash(gh api *)", "Bash(sudo *)", "Bash(curl *)", "Bash(wget *)",
      "Read(**/.env*)"
    ]
  },
  "hooks": { "PreToolUse": [ { "matcher": "Edit|Write|Bash", "hooks": [ { "type": "command", "command": "/home/steflix/.local/share/autonomy/gate-guard.sh" } ] } ] }
}
```

(The file list is illustrative; the actual allowlist should follow the repo's layout and Gates.)

---

## 2. Can a headless prompt start a slash-command skill, incl. `disable-model-invocation`?

**Yes, as the first token of the prompt.**

- [headless], "Command support differs in `-p` mode": "User-invoked skills and custom commands work. To run one, start the prompt with `/skill-name`." Built-in terminal-only commands like `/login` don't work; skills from MCP servers aren't supported.
- Plugin skills are namespaced `/plugin-name:skill-name`. [skills] So `claude -p "/mattpocock-skills:implement <ticket or spec>"` starts `implement` even though its frontmatter has `disable-model-invocation: true`. [plugin: `skills/engineering/implement/SKILL.md`]
- Arguments after the name become `$ARGUMENTS` (or are appended as `ARGUMENTS: …` if the skill has no placeholder). [skills]
- Only **one** skill per prompt: "Through the Agent SDK or `claude -p`, Claude Code loads only the first skill, with the rest of the line as its arguments." [skills]
- `disable-model-invocation: true` means "Claude can't invoke the skill on its own"; if Claude tries to call it without `/name` appearing in the user's message as a separate word, Claude Code blocks the call. [skills] So one user-invoked skill can't chain to another. The plugin's own convention says the same: "A user-invoked skill may invoke model-invoked skills, but it can never reach another user-invoked skill." [plugin: `.agents/invocation.md`]
  - `implement` calls the Skill tool for `tdd` and `code-review`, which are model-invoked, so that chain works headless. [plugin: `implement/SKILL.md`]
  - User-invoked skills in 1.3.1 include `implement`, `implement-spec`, `triage`, `to-spec`, `to-tickets`, `retro`, `wayfinder`, `improve-codebase-architecture`, `grill-with-docs`, `ask-matt`, `setup-matt-pocock-skills`, `handoff`, `teach`, `grill-me` and others. [local: `grep -l "disable-model-invocation: true"`] Each needs its own `claude -p "/mattpocock-skills:<name> …"` run started by the runner.
- Not the same in `/loop`: a scheduled `/loop` fire does **not** run skills marked `disable-model-invocation: true`; they arrive as plain text. [sched] [skills] One more reason to drive runs from an external scheduler.
- When started from the prompt, a forked skill's stream-json messages carry `parent_tool_use_id` starting `forked-command-` (v2.1.287+). Useful for log parsing. [headless]

---

## 3. Auth on a subscription under systemd

- **Linux storage:** `/login` credentials live in `~/.claude/.credentials.json` (mode 0600), or under `$CLAUDE_CONFIG_DIR` if set. [auth] Present on this server, holding an OAuth access token plus refresh token. [local: `jq 'keys'`]
- **The `/login` sign-in expires and use doesn't extend it.** `claude auth status --text` prints `Sign-in ends: between … and …`; "Using Claude Code doesn't extend the login." Within 10 days of the end, `claude -p` with text output prints `Warning: this sign-in` on stderr. After expiry, requests fail with `Login expired`. [auth] On this server the current sign-in ends around 2026-12-30 to 2027-01-02, about four weeks out. [local: `claude auth status --text`] Relying on `.credentials.json` alone means the system goes down roughly monthly until someone runs `/login`.
- **Long-lived token:** `claude setup-token` opens the browser flow once and prints a **one-year** OAuth token. It's not saved anywhere; set it as `CLAUDE_CODE_OAUTH_TOKEN`. It "authenticates with your Claude subscription", needs Pro/Max/Ultra/Team/Enterprise, and is meant "for CI pipelines and scripts where browser login isn't available". It can't do Remote Control or claude.ai connectors; local MCP still works. Not read in `--bare`. [auth]
- **Precedence:** cloud-provider vars > `ANTHROPIC_AUTH_TOKEN` > `ANTHROPIC_API_KEY` (always used in `-p` if present) > `apiKeyHelper` > `CLAUDE_CODE_OAUTH_TOKEN` > Anthropic profiles > `/login` credentials. [auth] The unit must **not** inherit a stray `ANTHROPIC_API_KEY`, or runs bill the API instead of the subscription. [auth]
- **Env a systemd user unit needs:** `HOME` (so `~/.claude`, `~/.claude.json` and `~/.config/gh` resolve), `PATH` including `~/.local/bin`, and the token. The user manager's `PATH` here is `/usr/local/sbin:…:/snap/bin` without `~/.local/bin`, where `claude` is installed. [local: `systemctl --user show-environment`, `which claude`] Use an absolute `ExecStart` path or `Environment=PATH=…`. Put the token in an `EnvironmentFile=` with mode 0600 ("reads the environment variables from a text file"). [man:systemd.exec]
- **`gh`** reads its token from `~/.config/gh/hosts.yml` (plain file, works without a desktop keyring), and git operations use **ssh**. [local: `gh auth status`] So the unit also needs a usable SSH key without an interactive agent prompt (passphrase-less deploy key, or `gh auth setup-git` to switch to HTTPS with the gh token).
- **Usage limits:** the account is a **Pro** plan. [local: `claude auth status --text`, `subscriptionType`] Runs share that subscription's usage limits with the owner's interactive use (the docs say a setup-token "authenticates with your Claude subscription" [auth]). Hourly agent runs may exhaust them, so plan to skip Self-fixing runs when there is no Failure signal (see §7).
- Note: the Agent SDK docs say third-party *products* may not offer claude.ai login unless approved [sdk]. That applies to products shipped to others, not to the owner running their own CLI. The headless docs and `setup-token` explicitly cover scripted use of one's own subscription. [auth] [headless]

---

## 4. systemd user timers, lingering, flock, logging, timeouts

- **Lingering:** `loginctl enable-linger USER` spawns the user's manager at boot and keeps it after logout, "This allows users who are not logged in to run long-running services." [man:loginctl] **Already enabled** for the owner here (`Linger=yes`). [local: `loginctl show-user`]
- **Unit locations:** `~/.config/systemd/user/`. [man:systemd.unit]
- **Timers:** `OnCalendar=` for wallclock schedules; `Persistent=true` stores the last trigger and fires once on activation if a run was missed (e.g. machine off); `RandomizedDelaySec=` spreads starts; `AccuracySec=` defaults to 1 min. Multiple elapses during sleep give one activation. [man:systemd.timer]
- **Built-in overlap protection per unit:** "in case the unit to activate is already active at the time the timer elapses it is not restarted, but simply left running." [man:systemd.timer] So an hourly unit can't overlap itself. Hourly, daily and weekly are *different* units sharing one repo, `gh` identity and usage budget, so they still need a shared lock.
- **flock:** `flock -n LOCK cmd` fails at once if the lock is held; `-E N` sets that exit code (default 1); `-w SECONDS` waits with a timeout. [man:flock] Use `-E 75` and `SuccessExitStatus=75` so a skipped run doesn't show as failed. Use `-w` instead for the daily/weekly runs if they should queue behind an hourly run rather than skip.
- **Service type & timeouts:** use `Type=oneshot`. For oneshot the start timeout is **disabled by default**, and `RuntimeMaxSec=` has **no effect on oneshot**, so set `TimeoutStartSec=` explicitly (e.g. `45min` hourly, `3h` daily). [man:systemd.service] On timeout systemd sends SIGTERM, then SIGKILL after `TimeoutStopSec=`. [man:systemd.service] Claude exits 143 on SIGTERM and runs `SessionEnd` hooks. [headless] Leave enough `TimeoutStopSec` for them.
- **Logging:** stdout/stderr go to the journal by default (`DefaultStandardOutput=journal`). [man:systemd.exec] Read with `journalctl --user-unit=autonomy-fix.service` (`--user-unit` matches user units). [man:journalctl] Also keep the `--output-format json` result per run in a file (e.g. `~/.local/state/autonomy/runs/<ts>.json`) for the Weekly report: it has `session_id`, cost estimate and result. [headless]

Example units (illustrative):

```ini
# ~/.config/systemd/user/autonomy-fix.service
[Unit]
Description=URL Explainer Self-fixing run
[Service]
Type=oneshot
WorkingDirectory=/home/steflix/url-explainer
EnvironmentFile=%h/.config/autonomy/env          # CLAUDE_CODE_OAUTH_TOKEN=..., mode 0600
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/flock -n -E 75 %t/autonomy.lock %h/.local/share/autonomy/run.sh fix
SuccessExitStatus=75
TimeoutStartSec=45min
TimeoutStopSec=2min

# ~/.config/systemd/user/autonomy-fix.timer
[Timer]
OnCalendar=hourly
RandomizedDelaySec=5min
Persistent=true
[Install]
WantedBy=timers.target
```

Daily (`OnCalendar=*-*-* 03:00`) and weekly (`OnCalendar=Mon 07:00`) are the same with a different mode argument and timeout. Enable with `systemctl --user enable --now autonomy-fix.timer`.

---

## 5. Alternatives

| Option | What it is | Fit for "runs locally on this server" | Source |
| - | - | - | - |
| `/loop` (session-scoped cron) | Re-runs a prompt inside an **open** session; tasks die with the session; recurring tasks expire after 30 days; no catch-up for missed fires; does **not** run `disable-model-invocation` skills on fire. | Poor: needs a live session, can't start `/mattpocock-skills:implement`, no clean per-run context or exit status. | [sched] |
| Desktop scheduled tasks | Local tasks in Claude Desktop; only fire while the app is open and the computer awake. | Poor: needs a GUI app running on a headless server. | [desktop] |
| Cloud scheduled tasks (`/schedule`, ex-"routines") | Run on Anthropic's cloud from a fresh clone, min interval 1 h, default auto mode, push to `claude/`-prefixed branches. Research preview. Pro plan included. | Doesn't meet the requirement: no access to this server's files, services, `gh` login or local Gates; auto mode blocks self-merge by default. Possible fallback if the server is down. | [routines] [sched] |
| Agent SDK (TS/Python) | Library running the same Claude Code binary, with hooks/permissions as callbacks, skills/plugins loaded from `.claude`. | Possible later if the runner needs real logic (e.g. `canUseTool` callbacks). Docs point SDK quickstarts at API keys; for a shell-scriptable loop, `claude -p` is simpler and is what the SDK wraps. | [sdk] [headless] |
| GitHub Actions (`claude-code-action`) | Runs Claude in workflows, `schedule` triggers, `CLAUDE_CODE_OAUTH_TOKEN` supported, `/plugin:skill` prompts supported. | Doesn't meet the requirement on GitHub-hosted runners (and costs Actions minutes). Scheduled workflows run only from the default branch and are disabled after 60 days without activity in public repos. A self-hosted runner on this server would work but adds a moving part for no gain over systemd. | [gha] |

---

## 6. Hooks for guardrails

- Events: `SessionStart`, `PreToolUse` (can block), `PermissionRequest`, `PostToolUse`, `Stop` (can block stopping), `SessionEnd`, and more. [hooks]
- Hooks run in `-p` unless `--bare` (or `disableAllHooks`); hooks passed via `--settings` run too. [headless] [perm]
- `PreToolUse` input has `tool_name` and `tool_input` (e.g. `command` for Bash). `matcher` takes an exact name, a `|` list (`Edit|Write|Bash`) or a regex. The optional `if` field uses permission-rule syntax (`"Bash(git *)"`, `"Edit(*.ts)"`). [hooks]
- Blocking: exit **2** blocks the call and feeds stderr back to Claude, or print `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`. Silence doesn't approve. [hooks]
- A blocking hook beats allow rules (exit 2 runs before permission evaluation). Hook "allow" doesn't beat deny/ask rules. [perm] The documented pattern: allow broadly, then block specific things in a PreToolUse hook. [perm]
- Default hook timeout is 600 s for `command` hooks. [hooks] `$CLAUDE_PROJECT_DIR` points to the project root. [hooks]

Guardrails mapped to ADR 0001 ("a change that weakens a Gate is an Ask, never merged autonomously"):

1. **Gate-guard PreToolUse hook** (`Edit|Write|Bash`): deny edits to Gate files (Playwright/Vitest config, coverage thresholds, CI workflow files, `.husky/`, the hook script and settings file itself), and deny Bash that writes them (`sed -i`, `>` redirects, `git rm`) or skips them (`--no-verify`, `test.skip`/`.only` added). The ADR's exception is about *weakening*, not touching. A hook can't judge intent, so deny by path and let the agent file an Ask instead. Bash rules alone are bypassable, so the hook must inspect the full command text. [perm]
2. **Merge-guard PreToolUse hook** on `Bash(gh pr merge *)` (use `if`): before allowing, run `gh pr diff --name-only` and refuse if any Gate file changed, or if `gh pr checks` isn't all green. This puts the ADR rule at the one irreversible step, deterministically, not in a prompt. [hooks]
3. **Keep the guardrails out of the agent's reach:** define them in `~/.claude/settings.json` or the runner's `--settings` file outside the repo. Project `.claude/settings.json` sits inside the repo the agent edits and merges. `.claude/` is a protected path (denied in `dontAsk`) [modes], but whether Bash writes to protected paths are covered is "only partly stated" [modes], so don't rely on it alone. GitHub branch protection / required status checks on `main` is the backstop that doesn't depend on Claude Code at all.
4. **Stop hook (optional):** block finishing (`decision: "block"`) if the run's PR isn't merged or no Ask/report entry was written, to stop "did half the work and quit" exits. Bound it to avoid loops. [hooks]
5. **SessionEnd hook:** write a run record (branch, PR URL, outcome) for the Weekly report; it also runs on SIGTERM. [headless] [hooks]

---

## 7. Recommended runner design

1. **Scheduler:** three systemd **user** timers (lingering already on) → `Type=oneshot` services → one wrapper script `run.sh <fix|improve|report>`. `flock -n -E 75 $XDG_RUNTIME_DIR/autonomy.lock` around everything; explicit `TimeoutStartSec`; `Persistent=true`; journal logging plus a JSON result file per run. [man:systemd.timer] [man:systemd.service] [man:flock] [man:loginctl]
2. **Auth:** generate a one-year `claude setup-token`, store it as `CLAUDE_CODE_OAUTH_TOKEN` in a 0600 `EnvironmentFile`, make sure no `ANTHROPIC_API_KEY` is in the unit's environment, and set a yearly reminder (or have the weekly run check `claude auth status` and raise an Ask). Set `PATH` to include `~/.local/bin`. Confirm git push works non-interactively (ssh key or `gh auth setup-git`). [auth] [local]
3. **Isolation per run:** the wrapper `git fetch`es, creates a fresh `git worktree` from `origin/main` on a run-specific branch, runs Claude there, and removes the worktree afterwards. The owner's checkout is never touched, and Claude's "trust" keys on the main checkout root, so project rules still apply. [perm]
4. **Invocation (no `--bare`, no `--dangerously-skip-permissions`):**
   ```bash
   claude -p "/mattpocock-skills:implement $TASK" \
     --settings ~/.config/autonomy/claude-settings.json \
     --permission-mode dontAsk --permission-prompts none \
     --append-system-prompt-file ~/.config/autonomy/prompts/$MODE.md \
     --model opus --fallback-model sonnet \
     --max-turns 200 --output-format json > "$STATE/runs/$TS.json"
   ```
   - The wrapper decides *what* to work on (Failure signals for `fix`: failing CI on `main`, Sentry errors, `gh` security advisories; nothing found → exit 0 without calling Claude, which saves subscription usage) and then picks the skill. User-invoked skills must be the first token of the prompt, one per run. [headless] [skills]
   - `dontAsk` plus an explicit allowlist in a settings file outside the repo, rather than `auto`: it's deterministic, protected paths stay denied, and auto mode blocks self-merge by default. [modes] [automode]
5. **Guardrails:** Gate-guard and merge-guard PreToolUse hooks in the runner's settings file. Branch protection with required checks on `main` as the backstop. A Gate-weakening change ends as an open PR plus an Ask, never a merge. That's ADR 0001's one exception enforced in code, not in the prompt. [hooks] [perm]
6. **Observability:** journal plus per-run JSON (`session_id`, `total_cost_usd` estimate, `result`); the weekly run reads these for the Weekly report. `claude -r <session_id>` reopens any run for diagnosis. [headless]

Open items to check on the box before building: (a) `--max-turns` accepted by 2.1.337 despite missing from `--help`; (b) whether `Skill` needs an allow rule under `dontAsk`; (c) Pro-plan usage headroom for hourly runs. Consider making `fix` event-gated rather than unconditional.
