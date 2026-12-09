# systemd user units

`autonomy-run@.service` runs one Autonomy run of the loop named by its instance (`autonomy-run@improve.service` → `machinery/runner.ts --loop improve`). The loops' timers start it. They come with each loop.

What it expects on the home server (user `systemd`, with lingering on):

- `~/.local/share/autonomy/machinery`: a detached worktree of the repo, which the unit moves to `origin/main` before each run:
  `git -C ~/url-explainer worktree add --detach ~/.local/share/autonomy/machinery origin/main`
- `~/.local/share/autonomy/node`: a link to the Node 24 install, e.g.
  `ln -s "$(dirname "$(dirname "$(nvm which 24)")")" ~/.local/share/autonomy/node` (with corepack enabled, for `yarn`)
- `~/.config/autonomy/env`: the secrets file (mode 0600), including `CLAUDE_CODE_OAUTH_TOKEN`. The unit removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the environment, so runs always use the subscription.

Install a unit by linking it: `systemctl --user link "$PWD/machinery/systemd/autonomy-run@.service"`. Runs write their log to `~/.local/state/autonomy/runs.jsonl` and their transcripts to `~/.local/state/autonomy/runs/`; the journal has the runner's own lines (`journalctl --user-unit 'autonomy-run@*'`).
