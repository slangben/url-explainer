# Agents merge and deploy without human review

The Autonomy system may merge to `main` and deploy to production on its own whenever all Gates pass, for both Self-fixing and Self-improving changes. We chose this over PR-only or a fix/improvement split because the goal is a genuinely hands-off service; the owner steers through Weekly reports and Asks rather than per-change review.

The one exception: a change that **weakens a Gate** (lowers a threshold, skips or deletes a test, adds a coverage exclusion) is an Ask, never merged autonomously. Without it, Self-improving could quietly lower its own bar.

## Consequences

Gates and automatic rollback after a bad deploy are the only things between an agent's change and production, so their strength is load-bearing. We deliberately chose no kill switch.

Two later additions, made by the owner, count as weakening a Gate and are therefore Asks:
- **Changing an Owner rule** (`autonomy/owner-rules.md`), so lessons the agent learns can't wear down the owner's standing rules.
- **Changing what keeps the Autonomy system in check**: its guard hooks, permissions, runner, run caps and cadence. Otherwise it could grant itself more freedom or more of the owner's Claude quota.

There are no other protected paths.
