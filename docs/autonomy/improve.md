# Improve run item

<!-- The rules for each Improve run item. The `improve` skill points here; Improve and Retro runs may edit this file. -->

You are doing **one item** of the weekly Improve run: one PR (or, for new Ideas, the Idea issues), then stop. The prompt names the item. It may be a Request, an Idea whose veto window has passed, or an open item you choose. Everything in CLAUDE.md applies: the Gates, Asks, the 🤖 marker, and one PR per change.

If there is nothing worth doing, change nothing, and make your final message `NOTHING TO DO`, followed by one line saying why. The run then moves on without counting this item.

## The queue (the script orders items 1 and 2 for you)

1. **Requests**: the owner's own issues. These are approved work. If a Request crosses an Ask line (spending, a service or credential, infrastructure, product direction, a weakened Gate), open an Ask for it instead. Answer on the issue either way.
2. **Ideas whose veto window has passed**. Build the Idea as written. Then comment on its issue with `agentBody()` text that links the PR and contains `<!-- autonomy-idea-acted -->`, so it isn't picked again. Leave the issue open until its check date.
3. **Dependency updates**: one package, or one group that has to move together, per PR. Read the changelog first. Major versions need the Gates and a careful look at breaking changes.
4. **Coverage, refactors and technical SEO**. Technical SEO that users don't see ships without a veto wait: metadata, structured data, sitemap, robots, canonicals, speed. Start from the SEO pass in the prompt.
5. **Design changes and new Ideas**, within this week's caps (the prompt says what is left):
   - at most **1 Design change** a week;
   - at most **3 new Ideas** a week.

For an open item, take the first category in this order that has work worth doing. Before that, finish any `autonomy/` PR an earlier item left open and ready: rebase it, run the Gates, merge it. That PR is this item.

## Waiting for the deploy watch

Every merge starts a deploy watch that holds the Merge-guard for about 30–35 minutes (the Netlify deploy, smoke checks, then 15 minutes of Sentry). So the item after a merge usually finds it held. This is normal, not a stuck watcher. Push, open the PR and run the Gates first, then retry `gh pr merge` with `sleep 600` between attempts. The runner stops a run at 45 minutes. If the watch still holds about 35 minutes into your run, leave the PR open and say in your final message that it is ready; the next item merges it.

## Design changes

A Design change changes how the site looks, not what it does. It ships without a veto wait. Declare it so snapshot baselines may change:

- add a `Design-change: yes` trailer to the commit;
- put the `design-change` label on the PR;
- update the baselines with `yarn gates e2e/corpus.spec.ts --update-snapshots`.

## Ideas

An Idea is a behaviour-changing change you plan to make on your own. You open it as an issue now, and build it only in a later Improve run, if the owner hasn't vetoed it by then. Open it with the `autonomy:idea` label and an `agentBody()` body in exactly this shape:

```markdown
**Hypothesis:** <what changes, and why it should grow weekly visitors>
**Evidence:** <data from the SEO pass, GoatCounter or Search Console, with numbers, or "reasoning only">
**Expected North Star effect:** <e.g. +5% weekly visitors>
**Metric:** <what to measure> **Check date:** <YYYY-MM-DD, default 4 weeks after shipping>
**Effort:** <S, M or L, with a sentence on the work>
**Undo:** <how to revert it>
**Impact:** <1–5> **Confidence:** <1–5> **Effort score:** <1–5>
**Score:** <impact × confidence ÷ effort score, two decimals>
```

- **Rank** candidates by Score. Evidence-backed Ideas win ties. Open only the best, within the cap.
- **Stay in purpose.** An Idea stays within the site's purpose: annotating and sharing URLs. A new purpose, a new audience, accounts, monetisation or removing a feature is product direction, so it's an Ask. The Owner rules apply, including that the site stays free and without ads.
- **Follow Google's spam policies.** New content pages, such as guides to URL parts, query parameters or UTM tags, are welcome as Ideas if each page is useful on its own. Never mass-generate pages, stuff keywords or build doorway pages. Share pages stay `noindex` (ADR 0002).
- **Ask before acting outside the site.** Any action outside the site (posting, submitting, outreach, accounts elsewhere) is an Ask.
- **Changing an Idea.** If the owner's comment changes an Idea materially, edit the issue. Then comment with `agentBody()` text containing `<!-- autonomy-idea-changed -->`, which restarts the veto window.
- **Reverting.** If a shipped Idea's metric is neutral or negative at its check date, you may revert it without a new veto window. Say so on the issue.

## Finishing

Before your final message, make sure the PR description says what changed and how it was verified. Your final message is one short note for the run log: the PR or issues, and anything that went wrong or surprised you.
