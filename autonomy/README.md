# autonomy/

The owner's files for the Autonomy system. All are locked: the Gate-guard denies any change to them, and changing them is an Ask.

- `owner-rules.md`: the Owner rules.
- `merging`: `on` or `off`, read from `origin/main` by the merge-guard. It starts `off`; the owner switches autonomy on by merging the PR that sets it to `on` (spec #20, Bootstrap).
- `runner.json`: the run caps the runner applies: the usage gate (on, refusing at 90%; turn it off if setup-token runs never report usage, and monitor usage yourself), the 45-minute timeout, the turn limit, and the grace periods.
- `deploy-watcher.json`: the deploy watcher's settings: the site, how long it waits for a deploy, the Sentry window (15 minutes), the smoke retries, and the Share links it smoke-tests (one corpus entry per format).
- `poller.json`: the signal poller's caps (2 Fix runs per poll, 4 a day), the 3-strikes parking and its week, the date from which owner issues count as Requests, and how it runs the Gates on `main`.
- `report.json`: when the setup-token and the Netlify token expire (`YYYY-MM-DD`, or `null` if unknown). The Weekly report opens a renewal Ask 30 days before each date. Update a date when you renew its token.
- `improve.json`: the Improve run's caps (5 items, 3 new Ideas and 1 Design change a week), the veto window, and the SEO pass's settings (the Search Console property, the low-CTR thresholds).
