# URL Explainer

A web service for annotating the parts of a URL and sharing the annotated URL as a link with a rich preview image. Maintained by an autonomous AI system.

## Sharing

**Share link**:
A link that carries a URL and its annotations entirely within itself, opening a read-only page with a rich preview image.
_Avoid_: short link, permalink

**Share link format**:
One version of how a Share link encodes its contents. Several formats can be live at once.
_Avoid_: version, encoding

**Retired format**:
A Share link format no longer fully supported; its links still open but show only what can be recovered, with an explanation.
_Avoid_: deprecated, legacy, expired

**Hit**:
A request for a share page or its preview image, counted by Share link format; zero Hits for long enough lets a format become a Retired format.
_Avoid_: visit, pageview, view

**Export key**:
A pasteable string that carries Library items or folders entirely within itself, used to move them into another browser. Issued Export keys keep importing, like Share links.
_Avoid_: bundle, transfer code, export string

**Compatibility corpus**:
The fixed set of example Share links and Export keys, per format, that must keep working. It only ever grows.
_Avoid_: fixtures, test links

## Autonomous maintenance

**Autonomy system**:
The set of agent loops, gates and reporting that keeps URL Explainer working and improving without a human in the loop.
_Avoid_: AI operator, bot, automation

**Failure signal**:
Objective evidence that something is broken: a failing test, a production error, or a security advisory.
_Avoid_: alert, issue, bug report

**Gate**:
An automated check a change must pass before the Autonomy system may merge it, such as the e2e suite or the coverage threshold.
_Avoid_: guard, check, guardrail

**Required flow**:
A named user journey that must always have a passing e2e test; removing or skipping one weakens a Gate.
_Avoid_: smoke test, critical path, happy path

**Design change**:
A change to how URL Explainer looks rather than what it does. It ships without a veto wait and is never an Ask.
_Avoid_: redesign, UI tweak

**Self-fixing**:
A change made by the Autonomy system in response to a Failure signal, done when that signal clears.
_Avoid_: auto-repair, healing

**Self-improving**:
A change made by the Autonomy system without a Failure signal, justified by evidence; includes improving the Autonomy system's own instructions, checks and standards.
_Avoid_: auto-enhancement, optimisation

**Ask**:
A request from the Autonomy system to the owner for something it cannot or may not do itself: spending money, adding a service or credential, changing infrastructure (such as adding a database or user accounts), weakening a Gate, changing an Owner rule, retiring a format, or changing product direction. A Design change is not a change of product direction. The only thing that blocks on the owner.
_Avoid_: request, approval, proposal

**Idea**:
A behaviour-changing change the Autonomy system plans to make on its own, announced in a Weekly report and acted on only if the owner has not vetoed it before the next Improve run. An Idea stays within the current purpose (annotating and sharing URLs); a new purpose, new audience, accounts, monetisation or removing a feature is product direction, and so an Ask. Refactors, coverage, dependency updates, technical SEO and Design changes are not Ideas.
_Avoid_: suggestion, proposal

**Owner rule**:
A standing rule written by the owner that the Autonomy system may follow but never change on its own.
_Avoid_: policy, constraint, guideline

**Retro run**:
The Autonomy system's weekly look back at its own runs, after the Improve run, which changes its instructions and standards.
_Avoid_: retrospective, review, reflection

**Request**:
An issue the owner opens for the Autonomy system: already-approved work that skips the veto and goes first in the next run, unless it crosses an Ask line.
_Avoid_: ticket, feature request, suggestion

**North Star**:
The one measure Self-improving work aims to grow: weekly visitors to URL Explainer.
_Avoid_: KPI, goal, target

**Improve run**:
The Autonomy system's weekly run of Self-improving work, the day before the Weekly report.
_Avoid_: improvement cycle, sprint

**Fix run**:
A run of Self-fixing work on one Failure signal, started when a check finds one.
_Avoid_: hotfix, repair job

**Weekly report**:
The Autonomy system's weekly summary to the owner of what changed, what it learned, and its open Asks and Ideas.
_Avoid_: digest, status update
