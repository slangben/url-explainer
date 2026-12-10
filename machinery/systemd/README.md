# systemd user units

- `autonomy-run@.service` runs one Autonomy run of the loop named by its instance (`autonomy-run@improve.service` → `machinery/runner.ts --loop improve`). The loops' timers start it. They come with each loop.
- `autonomy-poll.service` runs the signal poller; `autonomy-poll.timer` starts it at 05:00 and 17:00. Enable it the same way. It reads Dependabot alerts, so turn those on in the repo's security settings (without them it logs the error and carries on without advisories).
- `autonomy-improve.service` runs the Improve run; `autonomy-improve.timer` starts it on Sundays at 03:00. Enable it the same way. Its SEO pass reads Search Console through the service account in `SEARCH_CONSOLE_KEY_FILE` (in the env file), and PageSpeed Insights with `PAGESPEED_API_KEY`: a Google Cloud API key restricted to the PageSpeed Insights API, in the same project as the service account. Without a key, Google's shared quota is usually used up (429). The pass is saved as `~/.local/state/autonomy/seo/<date>.md`.
- `autonomy-retro.service` runs the Retro run; `autonomy-retro.timer` starts it on Sundays at 03:05, and the service waits (`After=`) until the Improve run has ended. Enable it the same way. It starts the `mattpocock-skills` plugin's retro skill, so that plugin must be installed and enabled for the user the units run as (`claude plugin install mattpocock-skills@claude-plugins-official`). Its inputs are saved as `~/.local/state/autonomy/retro/<date>.md`.
- `autonomy-deploy-watch.service` runs the deploy watcher; `autonomy-deploy-watch.timer` starts it every 5 minutes. Enable with `systemctl --user enable --now autonomy-deploy-watch.timer` after linking both. Before the first merge, let it run once: it judges the deploy that is live and makes it the last good one. Its state is `~/.local/state/autonomy/deploy-state.json`; after a failed rollback (`mode: "stuck"`, with an `autonomy:stuck` issue) it does nothing until you set `mode` back. For build logs in its Failure signals it uses the Netlify CLI (`netlify` on `PATH`, e.g. `npm i -g netlify-cli`); without it, signals carry Netlify's error message and admin link instead.

What it expects on the home server (user `systemd`, with lingering on):

- `~/.local/share/autonomy/machinery`: a detached worktree of the repo, which the unit moves to `origin/main` before each run:
  `git -C ~/url-explainer worktree add --detach ~/.local/share/autonomy/machinery origin/main`
- `~/.local/share/autonomy/node`: a link to the Node 24 install, e.g.
  `ln -s "$(dirname "$(dirname "$(nvm which 24)")")" ~/.local/share/autonomy/node` (with corepack enabled, for `yarn`)
- `~/.config/autonomy/env`: the secrets file (mode 0600), including `CLAUDE_CODE_OAUTH_TOKEN`; for the deploy watcher also `NETLIFY_AUTH_TOKEN`, `NETLIFY_SITE_ID`, `SENTRY_AUTH_TOKEN` and `GH_TOKEN`. The unit removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the environment, so runs always use the subscription.

Install a unit by linking it: `systemctl --user link "$PWD/machinery/systemd/autonomy-run@.service"`. Runs write their log to `~/.local/state/autonomy/runs.jsonl` and their transcripts to `~/.local/state/autonomy/runs/`; the journal has the runner's own lines (`journalctl --user-unit 'autonomy-run@*'`).
