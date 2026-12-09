# autonomy/

The owner's files for the Autonomy system. Both are locked: the Gate-guard denies any change to them, and changing them is an Ask.

- `owner-rules.md`: the Owner rules.
- `merging`: `on` or `off`, read from `origin/main` by the merge-guard. It starts `off`; the owner switches autonomy on by merging the PR that sets it to `on` (spec #20, Bootstrap).
