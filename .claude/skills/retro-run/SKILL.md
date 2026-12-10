---
name: retro-run
description: How the weekly Retro run works, started by machinery/retro.ts. Use when the prompt starts with /mattpocock-skills:retro and carries the week's Autonomy inputs. It says what you may change, how to cite evidence, and how to finish.
---

# Retro run

You are reviewing the Autonomy system's own week and improving its instructions. The prompt holds the week's inputs: the run log, rollbacks, first-attempt Gate failures, `autonomy:stuck` issues, vetoes and the owner's comments, plus the paths of the run transcripts. Read the transcripts for detail whenever a line in the inputs is unclear. Everything in CLAUDE.md applies: the Gates, Asks, the 🤖 marker, and one PR per change.

This replaces the retro skill's last step: don't present candidates and wait. Act on the strong ones, and say in your final message what you did and what you left alone.

## What counts as evidence

The best evidence is, in order:

1. **What the owner said**: vetoes, comments, PRs they closed without merging. An owner correction that would apply again is the strongest reason to change an instruction.
2. **What went wrong**: rollbacks, stuck issues, failed or timed-out runs, first-attempt Gate failures, guard denials.
3. **What cost time**: long runs, repeated searches, the same file found the hard way in several runs.

A single odd event is not a pattern unless it was expensive or the owner flagged it. No evidence, no change.

## What you may change

- `CLAUDE.md`, the project skills in `.claude/skills/`, the standards docs, `GLOSSARY.md` and the run prompts in `machinery/` (the text, not the logic).
- New ADRs for your own decisions.
- New automated checks (a test or a lint rule), added the way CLAUDE.md allows for Gate definition files. A mechanical mistake gets a check, not an instruction.

Never change `autonomy/owner-rules.md`. Changing a locked file, weakening a Gate, or changing or replacing an ADR the system didn't write is an Ask: open it with the evidence and carry on with the rest.

## How to change

- **One PR per change**, on a branch named `autonomy/retro-<slug>`. Its description cites the evidence: the run id, issue, PR or comment link, and a short quote. Then it says what changed and why that should prevent a repeat.
- **Consider removing as well as adding.** Before adding an instruction, look for one that it replaces, one that never mattered this week, or one that a check now enforces, and remove it. An instruction that doesn't change behaviour is noise.
- **Keep CLAUDE.md under about 200 lines** (`wc -l CLAUDE.md`). Prefer a pointer to a skill or doc over more text in CLAUDE.md.
- Write for agents: short, concrete, in the glossary's words.
- Run the full Gates before opening each PR, and merge as CLAUDE.md says when merging is on.

## Finishing

End with a short summary: the PRs and Asks you opened, each with its evidence in one line, and the candidates you rejected and why. If nothing needs changing, change nothing and make your final message `NOTHING TO CHANGE`, followed by why.
