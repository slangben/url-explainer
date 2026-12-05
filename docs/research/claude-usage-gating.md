# Reading Claude subscription usage to gate autonomous runs

**Question.** How can a script or a headless `claude -p` run reliably read the current subscription usage percentage for both the ~5-hour session window and the weekly window, so the Autonomy system can refuse to start at or above 90% and stop mid-run if usage crosses 90%? And what happens when a headless run hits the limit?

**Context.** The Autonomy system runs `claude -p` from systemd user timers on an always-on Linux server. It signs in with the owner's Claude subscription (OAuth, not an API key). The owner also uses that subscription interactively and for another project, so the gate must count all usage on the account, not just this machine's.

**Researched:** 2026-12-05, against Claude Code v2.1.337 (`claude --version` on the server), plan `pro` (`claude auth status`).

Tags used below:

- **[documented]**: an official Anthropic page states it.
- **[observed]**: seen on this server with v2.1.337. Repeat the check after upgrades.
- **[undocumented]**: comes from community sources or from fields no official page describes. It can change without notice.

---

## TL;DR

1. **Best pre-flight probe: send `/usage` as a headless prompt.** `claude -p "/usage" --output-format stream-json --verbose` returns an assistant message that carries a structured `usage_report.rate_limits.limits[]`. Each row has `kind` (`session`, `weekly_all`, …), `percent` (0–100) and `resets_at`. The command runs locally with no model call: on this server it took about 1.1 s and reported `total_cost_usd: 0` with 0 tokens [documented + observed]. The numbers come from Anthropic's servers, so they count usage from claude.ai, other machines and other projects.
2. **Best mid-run signal: the `rate_limit_event` message in `stream-json` output.** It is a documented message type with `status` (`allowed` / `allowed_warning` / `rejected`) [documented]. On this server it also carried an undocumented `unifiedWindows.five_hour.utilization` and `unifiedWindows.seven_day.utilization`, on a 0–1 scale [observed, undocumented].
3. **The status line JSON has exactly the right fields** (`rate_limits.five_hour.used_percentage`, `rate_limits.seven_day.used_percentage`) [documented]. However, the status line is an interactive-UI feature, and no page says it runs under `claude -p`. Don't rely on it for headless gating.
4. **Hooks get no usage data in their input.** The exception is `StopFailure`, which reports `error: "rate_limit"` after the fact [documented]. A `PostToolBatch` hook can still stop the agent loop before the next model call by returning `continue: false` [documented]. That makes it the right place to enforce a mid-run stop based on data the wrapper has collected.
5. **ccusage and similar log-based tools are unsuitable.** They read only this machine's local logs, so they miss claude.ai, other machines and the other project [documented by ccusage].
6. **`GET https://api.anthropic.com/api/oauth/usage`** returns the same `five_hour` and `seven_day` data. It is undocumented and only known from community code [undocumented]. Use it only as a fallback.

---

## 1. What the limits are (and that they are shared)

- Pro, Max and Ultra plans have a five-hour session limit and weekly limits. Both are visible under claude.ai **Settings > Usage**. Verified Ultra accounts have no five-hour session limit. [documented: [Usage limit best practices](https://support.claude.com/en/articles/9797557-usage-limit-best-practices)]
- "These limits are shared across Claude and Claude Code, meaning all activity in both tools counts against the same limits." Usage from IDEs counts too. [documented: [Using Claude Code with your Pro or Max plan](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan)]
- Usage counts against the session and weekly allowances at the same time. The session and weekly limits are shared across all models, while the Opus and Sonnet limits apply only to their own model family. [documented: [Errors: You've hit your session limit](https://code.claude.com/docs/en/errors#youve-hit-your-session-limit)]
- If the session limit is reached partway through a response, Claude Code "may keep working briefly so it can finish the step in progress" ("Usage limit reached · wrapping up"). Usage can therefore go slightly past 100%. [documented: [Using Claude Code with your Pro or Max plan](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan)]

Anything that reads usage from local logs therefore cannot meet the "count all usage on the account" requirement. Only server-reported figures can.

---

## 2. Documented and supported mechanisms

### 2.1 `/usage` sent as a headless prompt, with the structured `usage_report`

- `/usage` shows "session cost, plan usage limits, and activity stats". `/cost` and `/stats` are aliases. [documented: [Commands](https://code.claude.com/docs/en/commands)]
- When `/usage` is sent as a prompt, Claude Code returns the report as an assistant message and attaches `usage_report` (type `SDKUsageReport`) to that message. It does this only when all of the following hold: [documented: [Agent SDK TypeScript reference, `SDKAssistantMessage`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkassistantmessage)]
  - the session authenticates with a claude.ai credential
  - the credential shows a known plan type or carries the `user:profile` scope
  - the account isn't on usage-based billing
- **Gotcha:** a `claude setup-token` token passed as `CLAUDE_CODE_OAUTH_TOKEN` "doesn't qualify by default, because it carries only the `user:inference` scope". [documented: same section] Keep the normal `claude auth login` credential on the server rather than a setup-token if you want the structured report. Otherwise fall back to parsing the text.
- `SDKUsageReport.rate_limits.limits[]` rows have these fields: [documented: [`SDKUsageReport`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkusagereport)]
  - `kind`: for example `session`, `weekly_all`, `weekly_scoped`. "Classify a row on this, never on a label."
  - `group`
  - `percent`: 0–100
  - `resets_at`: ISO 8601, or null
  - `scope`
  - `severity`: `normal` / `warning` / `critical`
  - `is_active`
- When Claude Code couldn't get the plan's usage, `rate_limits` is `null`. The type is marked **experimental: its shape may change**. [documented: same]
- Local commands such as `/usage` "bypass the query loop", so they make no model call. [documented: [Agent SDK Python reference, `terminal_reason`](https://code.claude.com/docs/en/agent-sdk/python)]
- The usage endpoint behind `/usage` is itself rate limited. When a fetch fails, `/usage` shows the last bars this machine loaded within the past 60 minutes, with a `Showing last-known usage` note. Without such a snapshot it reports that the endpoint is rate limited. [documented: [Costs: Using the `/usage` command](https://code.claude.com/docs/en/costs)] The page describes the interactive screen. Whether the headless text or structured report marks stale data is **not documented**.

**Observed on this server** (v2.1.337, Pro, normal `claude auth login` credential):

```
$ claude -p "/usage" --output-format stream-json --verbose
exit 0; messages: system/init, assistant, result/success
result: total_cost_usd 0, all token counts 0, num_turns 0, duration ~1.1s
```

`usage_report` sat at the **top level of the assistant message** (next to `message`), not inside `message`:

```json
{"rate_limits":{"limits":[
  {"kind":"session","group":"session","percent":12,"resets_at":"2026-12-05T19:20:00.189073+00:00","scope":null,"severity":"normal","is_active":true},
  {"kind":"weekly_all","group":"weekly","percent":5,"resets_at":"2026-12-09T04:00:00.189094+00:00","scope":null,"severity":"normal","is_active":false}],
 "extra_usage":{"is_enabled":false,"monthly_limit":null,"used_credits":null,"utilization":null,"currency":null}}}
```

The human-readable text in `message.content` said `Current session: 12% used · resets …` and `Current week (all models): 5% used · resets …`. That makes a usable text fallback.

jq extraction:

```bash
claude -p "/usage" --output-format stream-json --verbose --no-session-persistence \
  | jq -r 'select(.type=="assistant" and .usage_report.rate_limits.limits != null)
           | .usage_report.rate_limits.limits[]
           | select(.kind=="session" or .kind=="weekly_all")
           | "\(.kind) \(.percent)"'
```

### 2.2 `rate_limit_event` in `stream-json` output

- `SDKRateLimitEvent` is part of the SDK message union: `{type: "rate_limit_event", rate_limit_info: {status: "allowed" | "allowed_warning" | "rejected", resetsAt?, utilization?, errorCode?, …}}`. It is "Emitted when the session encounters a rate limit." `errorCode: "credits_required"` means the subscription's included usage is exhausted. [documented: [`SDKRateLimitEvent`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent)]
- The CLI's `stream-json` output uses the same message protocol, and readers should "find each `result` message by `type`". [documented: [Run Claude Code programmatically](https://code.claude.com/docs/en/headless)]

**Observed on this server.** A one-line Haiku prompt (`total_cost_usd` about $0.0016) emitted one `rate_limit_event` even though nothing was near a limit:

```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796498400,"rateLimitType":"five_hour",
 "overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,
 "unifiedWindows":{"five_hour":{"utilization":0.14,"resetsAt":1796498400,"status":"allowed"},
                   "seven_day":{"utilization":0.05,"resetsAt":1796788800,"status":"allowed"}}}}
```

What this observation shows:

- The documented top-level `utilization` field was **absent** on this `allowed` event.
- Per-window figures appeared only in the **undocumented** `unifiedWindows` object, on a 0–1 scale (0.14 = 14%). That is a different scale from `/usage`'s 0–100 `percent`. [observed]
- How often the event fires (every API response, or only some) is **not documented**. It was seen once in a single-request run. [observed]
- The figures come from the server, so they reflect the whole account at the moment of each API call. The 5-hour figure moved from 12% to 14% in the minutes between the two checks, which is consistent with this. [observed]

### 2.3 Status line JSON: right fields, wrong surface

- The status line script gets these on stdin: `rate_limits.five_hour.used_percentage` and `rate_limits.seven_day.used_percentage` (0–100), plus `…resets_at` (Unix epoch seconds). [documented: [Customize your status line](https://code.claude.com/docs/en/statusline)]
- `rate_limits` "appears only for claude.ai Pro, Max, and Ultra subscribers … Even then, it appears only after the first API response in the session. Each window … may be independently absent, and Claude Code drops a window once its `resets_at` time passes." [documented: same]
- The status line is a UI row "at the bottom of Claude Code". Its update triggers are UI events: a new assistant message, `/compact`, vim mode, and a `refreshInterval` timer. [documented: same] No page says it runs in `-p` mode, and this research did not test that. **Don't build the headless gate on it.** It is a good fit for the owner's interactive sessions.

### 2.4 Hooks

- No hook's input carries usage percentages. `StopFailure` fires "when the turn ends due to an API error", with `error` set to one of `rate_limit`, `billing_error`, `authentication_failed`, …. `last_assistant_message` holds the error text, for example `"API Error: Rate limit reached"`. Its output and exit code are ignored, so it is useful only for logging and alerting. [documented: [Hooks: StopFailure](https://code.claude.com/docs/en/hooks#stopfailure)]
- `PostToolBatch`: "Returning `decision: "block"` or `continue: false` stops the agentic loop before the next model call." [documented: [Hooks: PostToolBatch](https://code.claude.com/docs/en/hooks#posttoolbatch)] The general `continue: false` field means "Claude stops processing entirely after the hook runs". [documented: [Hooks: JSON output](https://code.claude.com/docs/en/hooks)] This is the supported way for something outside Claude to halt a run between steps.
- Notification types `quota_auto_resume_*` exist, but they apply to the interactive auto-continue wait. [documented: [Hooks: Notification](https://code.claude.com/docs/en/hooks)]

### 2.5 `--output-format json` result fields

- The `result` message carries `total_cost_usd` and `modelUsage`. Both are "client-side estimates", in dollars or tokens, **not plan percentages**. [documented: [headless](https://code.claude.com/docs/en/headless), [`SDKResultMessage`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage)]
- `--max-budget-usd` caps estimated dollar spend, not plan percentage. [documented: `claude --help`; [headless](https://code.claude.com/docs/en/headless)] It can serve as a secondary per-run cap, but it is not the 90% gate.

### 2.6 `/status` and `claude auth status`

- `/status` shows "version, model, account, and connectivity". It does not show usage. [documented: [Commands](https://code.claude.com/docs/en/commands)]
- `claude auth status` printed `loggedIn`, `authMethod: "claude.ai"`, `subscriptionType`, `loginExpiresAt` and org fields, but **no usage** [observed]. It is still useful as a pre-check that the login hasn't expired.

### 2.7 OpenTelemetry

- The [Monitoring](https://code.claude.com/docs/en/monitoring-usage) page documents no plan-usage or quota metric. A search of that page for "rate limit" and "quota" found only an auto-mode classifier note. [documented by absence]

---

## 3. Undocumented mechanisms

### 3.1 `GET https://api.anthropic.com/api/oauth/usage`

- Community crates call it with the Claude Code OAuth bearer token and the header `anthropic-beta: oauth-2025-04-20`. It returns `five_hour` and `seven_day` objects with `utilization` (0–100) and `resets_at`, plus `extra_usage`. [undocumented: e.g. [claude-usage crate](https://docs.rs/crate/claude-usage/0.2.3/source/README.md), [cship usage_limits.rs](https://docs.rs/crate/cship/1.7.0/source/src/usage_limits.rs)]
- A Claude Code GitHub issue notes that its fields "weren't documented". No Anthropic staff confirmed the endpoint as a supported API. [undocumented: [anthropics/claude-code#34348](https://github.com/anthropics/claude-code/issues/34348)]
- Calling it means reading the OAuth access token out of `~/.claude/.credentials.json` and refreshing it yourself.
- **Recommendation:** don't. Section 2.1 gets the same data through the supported binary, which handles token refresh and the endpoint's own rate limiting.

### 3.2 `unifiedWindows` in `rate_limit_event`

See section 2.2. The field is observed but not described anywhere, so treat it as best-effort.

### 3.3 Log-based estimators (ccusage and similar)

- ccusage "reads the local usage files that coding CLIs already generate" (Claude Code: `~/.claude/`, `~/.config/claude/projects/`). It "only analyzes data from your current machine", and its "costs are estimates". [documented by the tool: [ccusage guide](https://ccusage.com/guide/)]
- It cannot see claude.ai use, the owner's other machines, or usage that never touches this server's logs. **It fails the "count all usage" requirement. Do not use it as the gate.**

---

## 4. What happens when a headless run hits the limit

- Message text: `You've hit your session limit · resets 3:45pm`, `You've hit your weekly limit · resets Mon 12:00am`, or `You've hit your Opus limit · resets …` / `You've hit your Sonnet limit · resets …`. "Claude Code blocks further requests until the reset time shown." [documented: [Errors](https://code.claude.com/docs/en/errors#youve-hit-your-session-limit)]
- Before the limit, Claude Code may warn with text such as `You've used 85% of your session limit · resets 3:45pm`. [documented: same]
- **No automatic wait in `-p`.** The wait-and-continue behaviour is for interactive sessions. "Claude Code doesn't offer the wait at all in these cases: Background sessions and `-p` runs." [documented: [Interactive mode: Wait for a usage limit to reset](https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset)]
- **Exit code:** "Claude Code exits with code 0 on success and a non-zero code when the run fails … When a failure happens inside the run … Claude Code prints the failure as the result on stdout." [documented: [headless](https://code.claude.com/docs/en/headless)]
  - A failure inside the run (missing auth via `--bare`) exited with **1** on this server [observed].
  - In that case the `result` message had `subtype: "success"` **but** `is_error: true`, plus `terminal_reason: "api_error"` and the error text in `result` [observed]. **Branch on `is_error`, not on `subtype`.**
  - A real usage-limit rejection was **not** reproduced, because that would consume the quota.
- Expected shape of a usage-limit failure:
  - Exit code non-zero (documented generally). [documented]
  - `is_error: true` and `terminal_reason: "api_error"`. `terminal_reason` is listed in [`SDKResultMessage`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage). [documented]
  - `api_error_status: 429`. The field is documented as "the HTTP status code of the API error that terminated the conversation". [documented]
  - `result` text starting `You've hit your … limit`. [documented messages; shape inferred]
  - A `rate_limit_event` with `status: "rejected"`. [documented type; inferred in this case]
- **Retries:** retryable errors emit `system/api_retry` events with `error: "rate_limit"`, `retry_delay_ms`, and so on. [documented: [headless: Handle API retries](https://code.claude.com/docs/en/headless#handle-api-retries)]
  - With `CLAUDE_CODE_RETRY_WATCHDOG=1`, a request keeps waiting for a session or weekly reset. `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS` caps that wait, and if the reset is further away "the request fails at once". [documented: [Errors: Tune retry behavior](https://code.claude.com/docs/en/errors#tune-retry-behavior)]
  - **Leave the watchdog unset** for this system. Otherwise a timer-launched run could sit for hours waiting on the owner's quota.
- `API Error: Server is temporarily limiting requests (not your usage limit)` is a short server throttle, unrelated to plan quota, and is retried automatically. [documented: [Errors](https://code.claude.com/docs/en/errors#server-is-temporarily-limiting-requests)] Don't treat it as "over 90%".
- `SIGTERM` makes `claude -p` exit with **143** and leaves the turn unfinished. `SIGINT` ends the turn. [documented: [headless: Stop a run with SIGTERM](https://code.claude.com/docs/en/headless#stop-a-run-with-sigterm)]

---

## 5. Auth and terms notes that affect the design

- `--bare` "never reads OAuth credentials", so a subscription-authenticated run **must not** use `--bare`. Confirmed: it failed with `Not logged in` on this server. [documented: [headless](https://code.claude.com/docs/en/headless); observed]
- `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` is a one-year token for scripts. [documented: [Authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)] It lacks `user:profile`, so `/usage` won't attach the structured report (see 2.1).
- "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." OAuth authentication "is designed to support ordinary use of Claude Code". [documented: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)] The owner running the unmodified `claude` binary on their own server under their own login fits "an end user signing in to the unmodified Claude Code binary with their own Claude subscription". It is still worth the owner knowing about the "ordinary, individual usage" framing.

---

## 6. Recommended gating mechanism

**Pre-flight gate (refuse to start).** A wrapper script that systemd runs before every autonomous `claude -p`:

1. Run `claude auth status`. If `loggedIn` is not true, abort and raise an Ask.
2. Run the probe:

   ```bash
   claude -p "/usage" --output-format stream-json --verbose --no-session-persistence
   ```

   Take the `percent` of the rows whose `kind` is `session` and `weekly_all`.
3. Refuse to start (exit 0 with a "skipped: usage" log line, so the timer simply retries later) in any of these cases:
   - either value is **≥ 90**
   - `usage_report` or `rate_limits` is missing or `null`
   - the text contains `last-known` or `rate limited`

   **Fail closed** on unknown data.
4. Optionally skip the run until the earlier relevant `resets_at`, rather than probing on every tick.

Cost per probe is $0 and 0 tokens (observed). Probe at most every few minutes, because the usage endpoint is itself rate limited (section 2.1).

**Mid-run stop (usage crosses 90%).** Run the real job with `--output-format stream-json --verbose` and have the wrapper read stdout line by line:

1. On each `rate_limit_event`:
   - if `rate_limit_info.status` is `allowed_warning` or `rejected`, treat usage as over the threshold
   - else if `unifiedWindows.five_hour.utilization` or `unifiedWindows.seven_day.utilization` is **≥ 0.90**, also treat it as over
   - when over, write a flag file (for example `$XDG_RUNTIME_DIR/claude-usage-stop`)
2. Independently, re-run the `/usage` probe every ~5 minutes while the job runs. This catches the owner's concurrent use even if this run makes few API calls, and doesn't depend on the undocumented `unifiedWindows`. If the probe reads ≥ 90, write the same flag file.
3. Configure a **`PostToolBatch` hook** that returns `{"continue": false, "stopReason": "usage ≥ 90%"}` when the flag file exists. This stops the agent loop cleanly before its next model call. (Supply the hook through settings the run loads, not `--bare`.)
4. Backstop: if the job is still running some grace period after the flag appears, send `SIGINT`, then `SIGTERM` (exit 143).
5. After exit, treat the run as failed in any of these cases:
   - exit code ≠ 0
   - `result.is_error == true`
   - `terminal_reason == "api_error"` with `api_error_status == 429` or result text matching `You've hit your .* limit`

   Then back off until the reset time and don't retry immediately. Leave `CLAUDE_CODE_RETRY_WATCHDOG` unset.

### Reliability caveats

- **`SDKUsageReport` is explicitly experimental** ("its shape may change"), and `unifiedWindows` is undocumented. Pin a tested Claude Code version, or add a self-test that fails closed and raises an Ask when the expected fields disappear after an auto-update.
- **Credential scope matters.** A `setup-token` / `CLAUDE_CODE_OAUTH_TOKEN` credential lacks `user:profile`, so the structured report may be missing. Keep the full `claude auth login` credential (its expiry shows in `claude auth status` as `loginExpiresAt`), or fall back to parsing the `Current session: N% used` / `Current week (all models): N% used` text.
- **Staleness.** When the usage endpoint is rate limited, `/usage` can serve last-known figures up to 60 minutes old. Whether headless output flags this is undocumented, so fail closed if the text mentions last-known or rate-limited data.
- **Reaction lag.** Usage is only re-read between checks. The owner can push usage from 85% to over 90% between two probes, and the wrap-up allowance can overshoot 100%. Ninety percent is a soft target: expect occasional overshoot of a few points. Use a lower internal threshold (for example 85%) if the hard ceiling must hold.
- **Other windows.** Per-model weekly limits (Opus or Sonnet, `weekly_scoped` rows) and the Max/Ultra Fable weekly limit also exist. The decision names only the session and weekly windows, but a scoped limit can still stop a run (section 4).
- **Ultra verified accounts** have no five-hour row. Treat a missing `session` row as "not applicable" only if the plan is known to be Ultra. Otherwise fail closed.
- **Unverified here:** the exact exit code and JSON of a real usage-limit rejection, and how often `rate_limit_event` fires. Both were inferred from docs and one low-cost observation, not reproduced at the limit.
