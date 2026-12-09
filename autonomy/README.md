# autonomy/

The owner's files for the Autonomy system. All are locked: the Gate-guard denies any change to them, and changing them is an Ask.

- `owner-rules.md`: the Owner rules.
- `merging`: `on` or `off`, read from `origin/main` by the merge-guard. It starts `off`; the owner switches autonomy on by merging the PR that sets it to `on` (spec #20, Bootstrap).
- `runner.json`: the run caps the runner applies: the usage gate (on, refusing at 90%; turn it off if setup-token runs never report usage, and monitor usage yourself), the 45-minute timeout, the turn limit, and the grace periods.
