# URL Explainer

A Next.js 16 app that breaks a URL into its parts, lets people describe each part, keep them in a local Library, and share a read-only breakdown as a Share link. Deployed on Netlify; analytics in GoatCounter (aggregate, no cookies); errors in Sentry. The README has the details on setup, the Gates, coverage, snapshots and the machinery.

Use the words in `GLOSSARY.md` (Share link, Gate, Ask, Design change, …), and respect the decisions in `docs/adr/`.

@autonomy/owner-rules.md

## Working in this repo

- Node 24 (`nvm use`), Yarn via corepack.
- Keep Next.js on its latest stable version (the owner's wish): its upgrade comes first among dependency updates.
- `yarn gates` runs every Gate in order: lint (zero warnings), typecheck, build, e2e under coverage, machinery tests. Arguments go to Playwright (`yarn gates e2e/editor.spec.ts`); only a run with no arguments checks the Required flows and the test count.
- `yarn machinery` runs just the machinery tests.
- Test through the highest seam, never internals:
  - the app: Playwright e2e against `next start` of a production build (`e2e/`). Every app source file must stay at 100% coverage; remove code that can't run rather than excluding it.
  - the machinery (`machinery/`): entry points as processes against the fake services (`machinery/test/fake-services.ts`) and the stub `claude`; guard hooks through their stdin/stdout interface.
- Editing existing test bodies is fine. Removing tests, or adding `skip`, `fixme`, `only` or retries, weakens a Gate.
- When you add e2e tests, raise `e2e/test-count` to the new total (the Gate runner says so).
- Snapshot baselines (`e2e/__snapshots__/`) change only in a Design change.
- GitHub comments that report your own work (smoke tests, research, status) end with `<!-- autonomy-system -->`, in interactive sessions too: the machinery reads an unmarked comment as the owner's word. Leave the marker off when you record the owner's decision, and off issues you file for the owner.

## Gates and Asks (ADR 0001)

Changes merge without human review when every Gate passes. The exception: **a change that weakens a Gate is an Ask**, never merged autonomously. A change weakens a Gate if it:

- changes a locked file at all: `scripts/gates.sh`, `e2e/coverage/` (including the exclusion file), `machinery/hooks/`, `.claude/settings.json`, `autonomy/owner-rules.md`, `autonomy/merging`, `autonomy/runner.json` (the run caps), `autonomy/deploy-watcher.json`, `autonomy/poller.json`, `autonomy/improve.json`, `autonomy/report.json`;
- changes an additions-only Gate definition file other than by adding lines: `playwright.config.ts`, `eslint.config.mjs`, `tsconfig.json`, `machinery/tsconfig.json`, `e2e/required-flows.ts`, `e2e/corpus/`, `e2e/analytics-gate.ts`, `machinery/test/hooks/`;
- lowers `e2e/test-count`;
- adds `skip`, `fixme`, `only` or `fail` markers, or retries, to tests or their config;
- changes a snapshot baseline outside a declared Design change.

`machinery/hooks/gate-files.ts` is the mechanical definition; the guard hooks enforce it. Other Asks: spending money, adding a service or credential, changing infrastructure, retiring a Share link format, product direction.

## Autonomy runs

These rules apply when you run as the Autonomy system (started by the runner, which sets `AUTONOMY_RUN=1`). The guard hooks in `.claude/settings.json` enforce them only then.

- **Guard hooks.** If a hook denies a call, don't look for another way to do the same thing. Open an Ask instead (below), and carry on with work that doesn't need it.
  - Gate-guard: edits that weaken a Gate. Edit Gate definition files with the Edit tool, adding lines only; shell commands that mention a guarded file and could write (any `>` counts) are denied.
  - Merge-guard: `gh pr merge` while merging is off (`autonomy/merging` on `origin/main`), during a deploy watch, without a Gate runner pass on the PR's current head, or for a PR that weakens a Gate.
  - Label-guard: `autonomy:vetoed` is the owner's; never set or remove it.
  - Branch-guard: work only on branches named `autonomy/<loop>-<slug>` and their PRs. Never push to `main` or to the owner's branches, and never change the owner's PRs.
- **Before merging:** with the PR's head checked out and a clean tree, run `yarn gates` with no arguments. Call it by that name, in a command of its own: the Gate-guard denies any command that names `gates.sh` and contains a `>`, whether a log redirect or the `<…>` of a commit trailer. A passing full run records the commit as verified. If `main` moved, rebase, push, and run it again.
- **Merge** with `gh pr merge <n> --squash --delete-branch --repo slangben/url-explainer`. Without `--repo`, gh merges and then fails switching to `main`, which the owner's worktree holds, so the remote branch isn't deleted.
- **`gh pr edit` fails** on the runner's gh 2.45 (a Projects (classic) error). Add a label with `gh api -X POST repos/slangben/url-explainer/issues/<n>/labels -f 'labels[]=<label>'`. To update a PR description, post a 🤖 PR comment.
- **Fix runs** come from the signal poller, one signal or owner follow-up each, with the evidence in the prompt. Clear that and nothing else. A signal still failing after 3 Fix runs is parked with an `autonomy:stuck` issue.
- **Improve runs** do one item each, by the rules in `docs/autonomy/improve.md`: the queue order, the weekly caps and the Idea template.
- **Retro runs** review the week's runs and change these instructions, by the rules in `docs/autonomy/retro.md`.
- **After merging:** the deploy watcher judges the deploy (smoke checks, then 15 minutes of Sentry) and rolls production back if it's bad. The merge-guard denies the next merge until it has judged `main`'s newest commit, so wait for it.
- **Design changes** are declared with a `Design-change: yes` commit trailer and the `design-change` PR label. Only then may snapshot baselines change (`yarn gates e2e/corpus.spec.ts --update-snapshots`).
- **Everything you write on GitHub** (issue and PR bodies, comments) starts with 🤖 and ends with the hidden marker `<!-- autonomy-system -->`. In code, use `agentBody()` from `machinery/github/marker.ts`. Anything without the marker was written by the owner.
- **Labels:** `autonomy:report`, `autonomy:ask`, `autonomy:idea`, `autonomy:stuck`, `autonomy:vetoed` (the owner's only).
- **An Ask** is an issue labelled `autonomy:ask` that states what you want to change, why, the evidence, and what happens if the owner says no. Link the PR if there is one, and leave the PR open.
- **One PR per change.** Keep it small and say in its description what it does and how it was verified.

## These instructions

You may edit this file, the run rules in `docs/autonomy/`, the standards docs and the glossary freely (not `.claude/`: Claude Code doesn't let runs write there, so the skills only point to `docs/autonomy/`), and add ADRs for your own decisions. Each change must cite its evidence. Keep this file under about 200 lines: when adding, look for something to remove.
