# URL Explainer

Annotate the parts of a URL and share it as a link with a rich preview image. Live at [url-explainer.com](https://url-explainer.com). The site is maintained by an autonomous AI system; see `GLOSSARY.md` and `docs/adr/`.

## Requirements

- Node 24 (`nvm use` reads `.nvmrc`)
- Yarn 4, through corepack (`corepack enable`)
- Docker, for the e2e browser

## Develop

```bash
yarn install
yarn dev        # http://localhost:3000
```

## Gates

Every change must pass the Gates before it merges:

```bash
yarn gates
```

This runs, in order, and stops at the first failure:

1. **lint**: `eslint --max-warnings 0`
2. **typecheck**: `next typegen` then `tsc --noEmit`, for the app and for `machinery/`
3. **build**: `next build`
4. **e2e**: the Playwright suite against `next start` of a separate coverage build, then a coverage report. The browser runs in the official Playwright Docker image, pinned to the same version as `@playwright/test`, so rendering is identical on every machine. Retries are off, and `test.only` fails the run.
5. **machinery**: the Autonomy machinery's test suite (`yarn machinery`), with a coverage table that has no threshold.

Arguments after `yarn gates` go to Playwright, for example `yarn gates e2e/smoke.spec.ts`. A full run (no arguments) also requires the e2e suite to have exactly as many tests as `e2e/test-count` says: raise it when you add tests. When a full run starts on a clean tree and passes, it records the commit as verified (in `.git/autonomy-verified`), which the merge-guard requires before an Autonomy run may merge.

To run the e2e tests against a build you already have, with a local browser instead of the Docker one: `yarn e2e`. Run `npx playwright install chromium` once first.

e2e tests import `test` from `e2e/fixtures.ts`, which blocks every request to GoatCounter and Sentry, so tests never reach production analytics or error monitoring.

Share pages and their OG images are counted by the server (see `app/lib/server-hits.ts`), through GoatCounter's count API. It needs two server-only environment variables: `GOATCOUNTER_URL`, the site's base address, and `GOATCOUNTER_COUNT_TOKEN`, an API key that may only count. Without them every such Hit fails and is reported to Sentry, while the page itself is unaffected. In the e2e suite they point at a local fake (`e2e/fake-goatcounter.mjs`), and the tests that read it (`e2e/server-hits.spec.ts`) run alone after all others. To run just those: `yarn gates e2e/server-hits.spec.ts --no-deps`.

### Machinery

`machinery/` holds the Autonomy system's machinery: TypeScript that Node 24 runs directly (no build step), linted and typechecked with the rest of the repo (its own `machinery/tsconfig.json` sets Node's module rules). Its service clients in `machinery/services/` (Netlify, Sentry in the EU region, GoatCounter, Search Console and GitHub) each read their base address from an environment variable: `NETLIFY_API_URL`, `SENTRY_URL`, `GOATCOUNTER_URL`, `SEARCH_CONSOLE_API_URL` with `GOOGLE_TOKEN_URL`, and `GITHUB_API_URL`. Without one, a client uses the production address.

Its tests (`machinery/**/*.test.ts`, `node:test`) point those variables at a fake HTTP server for all five services (`machinery/test/fake-services.ts`; its `env` holds every address and a fake credential), and put a stub `claude` first on `PATH` (`machinery/test/stub-claude/`). `scriptClaude(runs)` scripts the stub: each call plays the next run, a list of stream-json events to emit (`rateLimitEvent`, `result`, …), waits, stderr text and an exit code, and every call is recorded.

### Guard hooks

`.claude/settings.json` wires four PreToolUse hooks from `machinery/hooks/` (Gate-guard, merge-guard, label-guard, branch-guard) and holds the allow list Autonomy runs use. The hooks enforce only when `AUTONOMY_RUN=1`, which the runner sets; in your own sessions they exit at once. What they enforce is in `CLAUDE.md`; the mechanical definition of weakening a Gate is `machinery/hooks/gate-files.ts`. Merging is off until `autonomy/merging` on `main` says `on`. The deploy watcher marks a watch in progress with a `deploy-watch` file in the state directory (`$AUTONOMY_STATE_DIR`, default `~/.local/state/autonomy`).

### Runner

`machinery/runner.ts` runs one Claude run of a loop: `node machinery/runner.ts --loop <fix|improve|retro|report> [--item <id>] [--skill <name>] [--prompt <text> | --prompt-file <path>]` (without a prompt it reads `autonomy/prompts/<loop>.md`). It:

1. takes the shared lock (Fix runs go first);
2. pings Claude with one Haiku line and refuses at ≥90% of either usage window, or when the ping reports no figures;
3. runs `claude -p` in `dontAsk` mode, in a fresh worktree from `origin/main` on an `autonomy/<loop>-…` branch;
4. stops the agent if usage reaches 90% mid-run, through the usage-stop hook and then SIGTERM;
5. stops it at the timeout or the turn limit;
6. appends a line to `~/.local/state/autonomy/runs.jsonl` and removes the worktree.

Its caps are in `autonomy/runner.json`; set `usageGate` to `false` if Claude stops reporting usage. `machinery/systemd/` has the unit template and its install steps.

### Improve run

`machinery/improve.ts` runs on Sundays at 03:00. It starts with an SEO pass, a plain script that gathers:

- Lighthouse SEO and performance, and Core Web Vitals, from PageSpeed Insights;
- the structured data on the home page and a Share link;
- Search Console queries and pages with many impressions but a low CTR;
- the sitemaps, and URL Inspection of each URL in `sitemap.xml`.

Then it starts up to 5 item runs, one Claude run each, with the `improve` skill, which points to the rules in `docs/autonomy/improve.md`:

1. the owner's Requests;
2. Ideas whose veto window (6 days) has passed without the `autonomy:vetoed` label or a close, best score first;
3. open items, where the run picks dependency updates, then coverage, refactors and technical SEO, then a Design change or new Ideas, within the week's caps (3 Ideas, 1 Design change).

A run with nothing to do says so and doesn't use up an item. Its settings are in `autonomy/improve.json`.

### Owner setup

`scripts/owner-setup.sh` walks the owner through the steps only they can take (#43): the one-year setup-token, the Search Console service account, the PageSpeed Insights key, the token expiry dates, and Netlify's and Sentry's alert emails. It opens each page, says what to click, writes the values to `~/.config/autonomy/env`, and checks each one against its API. Run it again to renew a token.

### Weekly report

`machinery/report.ts` runs on Mondays at 07:00 and covers the ISO week that just ended. It gathers, from GoatCounter, Search Console, Sentry, Netlify, the run log and GitHub:

1. the North Star (weekly visitors to pages, without events or OG images) and Search Console clicks and impressions, over five weeks;
2. a three-line Summary, written by one short Claude run from the rest;
3. Shipped: merged PRs grouped into Fix, Improve, Design change (with before and after snapshots), Retro and the owner's;
4. Production health: deploys, rollbacks, new and resolved Sentry errors, the Gate status of `main`, and when the credentials expire;
5. Usage: pageviews, events and Hits per Share link format, against last week;
6. Learned: instruction changes, and four-week trends in Fix run success, rollbacks, stuck signals, vetoes and first-attempt Gate failures;
7. new Ideas with their veto deadlines;
8. Ideas acted on, and metric follow-ups due;
9. open Asks with their age;
10. stuck signals;
11. event registry changes (`app/lib/analytics.ts` on `main`);
12. the week's peak Claude usage.

A section that can't be gathered says why. The report is the pinned issue `Weekly report <ISO year>-W<week>` (label `autonomy:report`); last week's is unpinned and closed. A second run in the same week updates the issue. It also opens a renewal Ask 30 days before the setup-token or the Netlify token expires; the dates are in `autonomy/report.json`.

### Retro run

`machinery/retro.ts` runs on Sundays straight after the Improve run. It gathers the week's inputs:

- the run log;
- rollbacks;
- first-attempt Gate failures (the first Gate run of each run that failed, from the run transcripts);
- `autonomy:stuck` issues;
- vetoes: vetoed or closed Ideas, and the system's PRs closed without merging, with the owner's comments as reasons;
- the owner's comments.

It saves them as `~/.local/state/autonomy/retro/<date>.md`, then starts one Claude run with the plugin skill `/mattpocock-skills:retro` and those inputs. The rules are in `docs/autonomy/retro.md`: one PR per instruction change, each citing its evidence, removing as well as adding, CLAUDE.md under about 200 lines. A week with nothing to change ends with `NOTHING TO CHANGE`.

### Signal poller

`machinery/poller.ts` runs every 12 hours and spends Claude usage only when there is work. It collects Failure signals: production broken and failed builds (from the deploy watcher), Sentry issues (ranked higher if first seen in the release in production), the Gates on `main` (skipped if the Gate runner already verified that commit), and Dependabot alerts. It also collects owner follow-ups: open Asks and Ideas where the owner commented last, and Requests (unmarked owner issues opened since `requestsSince`). It ranks them and starts one Fix run each, at most 2 per poll and 4 a day ("production broken" goes regardless). A signal seen failing again after 3 Fix runs is parked with an `autonomy:stuck` issue; it comes back after a week, or when related code changes on `main`, and its issue is closed when it clears. It also creates the `autonomy:*` labels. Its settings are in `autonomy/poller.json`, its state in `~/.local/state/autonomy/poller-state.json`.

### Deploy watcher

`machinery/deploy-watcher.ts` judges every deploy of `main` (merges and the owner's pushes): it finds the deploy by commit, waits until it's published, runs the smoke checks on the site (home page, a corpus Share link per format and its OG image, robots, sitemap, `/api/version`), and watches Sentry for 15 minutes. A bad deploy is rolled back by locking the last good one, verified, and handed to a Fix run; while locked, the next deploy is smoke-tested on its own URL and published only if it passes. A failed build becomes a Failure signal (`~/.local/state/autonomy/signals.jsonl`); a failed rollback opens an `autonomy:stuck` issue and stops the watcher. Its settings are in `autonomy/deploy-watcher.json`.

### Required flows

The Required flows are user journeys that must always have a passing e2e test. They're listed in `e2e/required-flows.ts`, and each one's test is titled with `requiredFlow(name)`, which gives `Required flow: <name>`. A full `yarn gates` run (no test filter) fails if any flow lacks a passing test. Renaming, removing or skipping one weakens a Gate.

### Compatibility corpus

`e2e/corpus/` holds synthetic Share links (legacy and v2) and Export keys (bundle version 1), frozen as the app produced them. `e2e/corpus.spec.ts` checks that each Share link's page shows its URL and descriptions and matches its snapshots: the page in light and dark, desktop and mobile, and the OG image. Each Export key must import to its expected Library contents.

The corpus is grow-only: never remove an entry or change its data. Add an entry as a pasted literal instead. Expectations and snapshots change only with an intended change to how a link is shown.

Snapshots live in `e2e/__snapshots__/` and are rendered by the browser in the pinned Docker image, so they only match there (`yarn e2e` with a local browser will differ). The tolerance is fixed in `playwright.config.ts`. After an intended visual change, update them with `yarn gates e2e/corpus.spec.ts --update-snapshots` and look at the new images before committing.

### Coverage

The e2e Gate measures which app source the tests run, from three places: the browser, `next start` (including the OG route) and `next build` (pages and metadata routes that are prerendered). It prints a per-file table and writes an HTML report to `coverage/index.html` (and `coverage/lcov.info` for tools).

The Gate fails unless every app source file is at 100% on lines, branches, functions and statements. Reach it with tests of real behavior, or by removing code that can't run. The only way to leave code out is an entry in `e2e/coverage/exclusions.json`, which gives a reason and is reviewed like code: a whole file is listed in its entry, and a part of a file is marked with a comment that names the entry, `/* v8 ignore next -- coverage-exclusion: <id> */`. Any `v8 ignore` (or `c8`, `istanbul`, `node:coverage`) comment without a known entry fails the Gate, and so does an entry nothing uses. Files that hold only types aren't counted.

The coverage build adds source maps, isn't minified (the minifier merges functions, which then can't be mapped back) and goes to `.next-coverage/`. It is never deployed, since Netlify builds without `E2E_COVERAGE`, and it never uploads source maps to Sentry. The research behind this setup is on the `research/e2e-code-coverage` branch.
