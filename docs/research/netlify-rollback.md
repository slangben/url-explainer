# Detecting, smoke-testing and rolling back Netlify deploys

Research for [ADR 0001](../adr/0001-agents-merge-and-deploy-without-human-review.md), which makes "automatic rollback after a bad deploy" one of the only two things between an agent's change and production. Question: how can the Autonomy system, which polls from a home server and cannot receive inbound webhooks, learn that a merged commit is live, decide whether it is bad, and roll it back?

Researched 2026-12-05. Sources are primary: Netlify's OpenAPI spec (v2.65.0) and docs, Netlify CLI docs, the Sentry API docs, and the source code of `@sentry/nextjs` 10.45.0 (the version in `yarn.lock`) and of `@netlify/plugin-nextjs` (the OpenNext adapter). Community-forum posts are used only where Netlify staff wrote them, and are marked as such.

Abbreviations: **[spec]** = <https://open-api.netlify.com/swagger.json> (rendered at <https://open-api.netlify.com/>), API base `https://api.netlify.com/api/v1` (spec `host` + `basePath`).

## What the repo tells us

- There is no `netlify.toml` in the repo, so all build settings live in the Netlify UI (observed: `git ls-tree origin/main`). Which branch Netlify publishes from could not be confirmed: no Netlify token is available here, and the GitHub repo webhooks are not readable with the available token. It can be checked read-only with `GET /sites/{site_id}`, whose `build_settings.repo_branch` field names the production branch [spec, `site.build_settings`].
- Commits on `main` carry no GitHub commit statuses or check runs, and the repo has no GitHub Deployments (observed via `gh api repos/slangben/url-explainer/commits/cad1f2e/status`, `/check-runs`, `/deployments`). So GitHub cannot be used to learn the deploy state today; the Netlify API has to be polled.
- `next.config.ts` wraps the config in `withSentryConfig` (org `stefanl`, project `javascript-nextjs`, `tunnelRoute: "/monitoring"`), with no `release` option and no `authToken`.
- The OG image route `app/s/[data]/og/route.tsx` declares `export const runtime = "edge"`.

## 1. Learning that the deploy for commit SHA X is published

### The objects

- A **deploy** has `id`, `build_id`, `state`, `error_message`, `branch`, `commit_ref`, `commit_url`, `context`, `skipped`, `locked`, `created_at`, `updated_at`, `published_at`, `deploy_url`, `deploy_ssl_url`, `admin_url`, `framework` and more [spec, `definitions.deploy`].
- A **build** has `id`, `deploy_id`, `sha`, `done`, `error`, `created_at` [spec, `definitions.build`].
- A **site** has a `published_deploy` object (same shape as a deploy) [spec, `definitions.site.published_deploy`].
- `COMMIT_REF` in a Netlify build is the "reference ID (also known as "SHA" or "hash") of the commit we're building" ([Netlify build env vars](https://docs.netlify.com/build/configure-builds/environment-variables/)). The deploy's `commit_ref` field has the same name; its value is not described in the spec.

### Deploy states

`listSiteDeploys` lets you filter by `state`, and the enum lists every state: `new`, `pending_review`, `accepted`, `rejected`, `enqueued`, `building`, `uploading`, `uploaded`, `preparing`, `prepared`, `processing`, `processed`, `ready`, `error`, `retrying` [spec, `/sites/{site_id}/deploys` parameters]. The API guide says: "You can poll the deploy to check the state: `GET /api/v1/deploys/{deploy_id}`. Once the state changes to `ready`, the deploy is live" ([Get started with the API](https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/)).

`ready` alone does not mean *published*. When the site is locked, new deploys "will be built and queued" but not published ([Netlify blog, auto publishing](https://www.netlify.com/blog/2021/12/04/controlling-auto-publishing-for-coordinated-releases/); [Manage deploys, Locked deploys](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#locked-deploys)). The reliable check that X is live is `GET /sites/{site_id}` → `published_deploy.id == <deploy id for X>` [spec].

### Finding the deploy for a SHA

- `GET /sites/{site_id}/builds?sha=<full sha>` takes a `sha` filter: "Filter builds by commit SHA (full SHA only; abbreviated SHAs not supported)" [spec, `listSiteBuilds`]. The build's `deploy_id` leads to the deploy [spec, `definitions.build`].
- Or: `GET /sites/{site_id}/deploys?production=true&branch=main&per_page=10`, then match `commit_ref`. Query filters available: `production`, `branch`, `state`, `deploy-previews`, `latest-published`, `page`, `per_page` [spec]. The deploys endpoint has no SHA filter [spec].
- Then poll `GET /deploys/{deploy_id}` (`getDeploy`) or `GET /sites/{site_id}/deploys/{deploy_id}` (`getSiteDeploy`) [spec].

### Polling budget

"You can make up to 500 requests per minute for most requests." Status comes back in `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` headers ([Get started with the API, Rate limiting](https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/)). Polling every 15–30 s is far inside that.

### Push notifications exist but don't fit

Netlify can emit deploy events (started, succeeded, failed, locked, unlocked, restored, and others) as outgoing webhooks, email (Pro and Enterprise only), Slack, GitHub commit statuses, GitHub commit checks (requires the Netlify GitHub App), or PR comments ([Deploy notifications](https://docs.netlify.com/deploy/deploy-notifications/)). Outgoing webhooks need an inbound endpoint, which the home server doesn't have. **GitHub commit checks/statuses** are a pollable alternative: once enabled, the Autonomy system could read deploy results from GitHub with the credentials it already uses. They are not enabled today (see "What the repo tells us").

## 2. Rolling back

### API and CLI

| Operation | Call | Source |
|---|---|---|
| Publish an old deploy | `POST /sites/{site_id}/deploys/{deploy_id}/restore` (`restoreSiteDeploy`): "Publishes a previous deploy of the site." Returns 201 | [spec] |
| Lock | `POST /deploys/{deploy_id}/lock` (`lockDeploy`): "Locks a deploy so that subsequent deploys are built but not published. **If the deploy is not the site's published deploy, locking publishes it first.** When publishing is gated, the publish and lock are queued and the API responds with 202 Accepted and the deploy; poll `getDeploy` to follow it." | [spec] |
| Unlock | `POST /deploys/{deploy_id}/unlock` (`unlockDeploy`) | [spec] |
| "Roll back" | `PUT /sites/{site_id}/rollback` (`rollbackSiteDeploy`): "Rolls back the production deploy to the deploy referenced by its `rollback_id`. Does nothing if the current production deploy has no `rollback_id`." `rollback_id` is not in the spec's deploy schema, so you can't tell in advance where it would go. **Don't use it.** | [spec] |
| CLI | `netlify api <operationId> --data '<json>' --auth <token>`, for example `netlify api getSite --data '{ "site_id": "123456" }'` | [CLI `api`](https://cli.netlify.com/commands/api/) |

The API guide lists restore as the rollback endpoint and says the response shows the restored deploy with `"state": "current"` ([Get started with the API](https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/)). `current` is not in the spec's state enum, so treat `state` on a restored deploy as unreliable and check `site.published_deploy.id` instead.

A rollback "doesn't trigger a new deploy but instead publishes a previous atomic deploy that is still available to you. Rollbacks are instantaneous" ([Manage deploys, Rollbacks](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#rollbacks)).

### Does restoring lock auto-publishing? No, so lock explicitly

- "If your Netlify site is connected to a Git repository and has auto publishing turned on, any new Git-triggered production deploys will overwrite the previously rolled back version" ([Manage deploys, Rollbacks](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#rollbacks)). Neither the docs nor the spec say that restore locks anything.
- Locking pins the site: "New deploys won't be published to the main site, although Netlify will still build them and they will be ready for whenever you want to publish them" ([Manage deploys, Locked deploys](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#locked-deploys)).
- Because `lockDeploy` "publishes it first" when the target isn't published [spec], **`POST /deploys/{last_good_id}/lock` alone is an atomic "roll back and freeze"**. Afterwards, check `site.published_deploy.id == last_good_id` and `published_deploy.locked == true` [spec, `deploy.locked`].
- Unlocking: "previously built deploys will not auto-publish when you re-start auto publishing" ([Netlify blog](https://www.netlify.com/blog/2021/12/04/controlling-auto-publishing-for-coordinated-releases/)). So deploys built while locked, including the fix, must be published explicitly.
- Interaction between manual publish and lock: a Netlify staff reply (2020-08-27) says "there are some operations - like manually publishing a deploy - that can turn off locked deploys intentionally" ([forum](https://answers.netlify.com/t/issues-with-deploys-that-have-auto-publishing-turned-off/21368)). Don't assume the lock survives a `restore`. Re-read `locked` after every publish, or publish with `lockDeploy`, which leaves the site locked by definition.

**Unlocking after a fix.** Once the fix commit F has built (`ready`) and passed the smoke test on its permalink: call `POST /deploys/{F}/lock` (publishes F and moves the lock to it), then `POST /deploys/{F}/unlock`. Or call `unlockDeploy` on the locked deploy and then `restoreSiteDeploy(F)`. In both cases, finish by checking `site.published_deploy.id == F` and `locked == false` [spec]. Between unlock and the next merge nothing gets published, because only new production builds auto-publish ([Manage deploys](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)).

### Caveats for a Next.js 16 site on Netlify

- **Everything server-side rolls back with the deploy.** Netlify's OpenNext adapter provisions a Netlify Function for SSR, ISR, route handlers and server actions, and an Edge Function for middleware ([Next.js on Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/)). "Functions deployed from Netlify are immutable", and they are deployed "along with the rest of your Netlify site, giving you the power of … instant rollbacks" ([Functions overview](https://docs.netlify.com/build/functions/overview/)).
- **OG image route (`runtime = "edge"`).** "SSR pages using the edge runtime run in your functions region with the Node.js runtime, rather than in edge locations" ([Next.js on Netlify, Limitations](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/); also [OpenNext Netlify](https://opennext.js.org/netlify)). The docs say "SSR pages", not route handlers. If the route ends up in the server function, it is versioned and rolled back like the rest. Either way, the smoke test should fetch it.
- **Environment variables are frozen per deploy.** "Each deploy … uses the environment variable values that were set at the time of deployment. To apply updated environment variable values, create a new deploy" ([Functions env vars](https://docs.netlify.com/build/functions/environment-variables/)). A rollback therefore brings back old env values too. If a secret was rotated and the old one revoked, the restored deploy can break.
- **Next.js cache data rolls back too.** The adapter stores its cache through `getDeployStore` from `@netlify/blobs` ([adapter source, `src/run/storage/regional-blob-store.cts`](https://github.com/opennextjs/opennextjs-netlify/blob/main/src/run/storage/regional-blob-store.cts)). Deploy-specific blobs "are kept in sync with their relative deploys if you do a rollback and … are cleaned up with automatic deploy deletion", and "locking a published deploy does not prevent you from writing to associated deploy-specific stores" ([Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)).
- **CDN cache.** "All new deploys invalidate the cache for the given deploy context by default" ([Caching overview](https://docs.netlify.com/build/caching/caching-overview/)). The docs don't say whether publishing an *old* deploy invalidates it. So the smoke test after a rollback must confirm, from a response, which build is actually served (see the recommendation), not just that it gets a 200.
- **Restore instead of rebuilding.** The adapter auto-updates "to the latest version on each project build" unless pinned ([Next.js on Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/)). A rebuild of an old commit (revert, then build) can therefore differ from the deploy that was known to be good. `restoreSiteDeploy`/`lockDeploy` reuse the exact old artifact. Reverting is still the right *follow-up* on `main`, so the next build is not the bad code again.
- **Retention.** Deploys are deleted after 30 days (90 on paid plans). Exempt are the published deploy, "the most recent successful production deploy", and the latest successful deploy per branch. Deleted deploys disappear from the API ([Manage deploys, Automatic deploy deletion](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#automatic-deploy-deletion)). Once a bad deploy is published, the previous good deploy loses both exemptions. If it is older than the retention period it can be deleted, so roll back promptly, and check that `getSiteDeploy(last_good)` still returns it before relying on it.
- **Skew protection (opt-in for Next.js via `NETLIFY_NEXT_SKEW_PROTECTION=true`).** With it on, "any production deploy that was ever published can still be accessed by the clients who received it", until their next hard navigation ([Deploy overview, Skew protection](https://docs.netlify.com/deploy/deploy-overview/); [Next.js on Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/)). So after a rollback, open tabs can keep talking to the bad deploy until they reload. Whether it is enabled can't be seen from the repo (it's a UI env var). Deploy permalinks bypass skew protection ([Deploy overview](https://docs.netlify.com/deploy/deploy-overview/)).
- **Permalinks are immutable.** Each successful deploy gets `https://<deploy_id>--<site>.netlify.app`, and "The web content at this URL never changes" ([Deploy overview, Definitions](https://docs.netlify.com/deploy/deploy-overview/)). That makes the permalink the right target for smoke-testing a specific build before or after publishing it. The spec exposes it as `deploy_ssl_url` [spec].

## 3. Tokens

### Netlify

- Auth is an OAuth2 bearer token. For scripts this is a personal access token (PAT) sent as `Authorization: Bearer <token>`. You "select an **Expiration** date" when creating it ([Get started with the API](https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/)). The spec declares a single `oauth2` security definition with no scopes [spec, `securityDefinitions`].
- A PAT "acts as a Netlify user". It works with the REST API and as `NETLIFY_AUTH_TOKEN` for the CLI. Resetting the password "permanently invalidates every personal access token" ([Netlify auth for agents](https://netlify.com/auth.md)).
- **There are no fine-grained scopes.** In 2020 Netlify staff said limited-scope tokens "are not available today", and in 2021 that there was "no news" ([forum](https://answers.netlify.com/t/restrict-auth-tokens-to-certain-actions-create-deploy/24098)). No current Netlify doc lists PAT scopes. The token can therefore do anything its user can do, which limits the damage to what that user's team role allows. Mitigations: a short expiry, storage only on the home server, and, if the plan allows it, a dedicated Netlify user whose team role is limited. Netlify's role permissions were not researched here.
- Endpoints needed: `getSite`, `listSiteBuilds`, `listSiteDeploys`, `getDeploy`/`getSiteDeploy` (read), plus `lockDeploy`, `unlockDeploy` and `restoreSiteDeploy` (write) [spec].

### Sentry (EU)

- Base URL: use the region domain `de.sentry.io` for EU-stored organizations ([Data storage location](https://docs.sentry.io/organization/data-storage-location/); [API overview](https://docs.sentry.io/api/)). All paths sit under `/api/0/` ([Requests](https://docs.sentry.io/api/requests/)). So: `https://de.sentry.io/api/0/organizations/stefanl/...`. The DSN host `ingest.de.sentry.io` (in `instrumentation-client.ts`) confirms the org is in the DE region.
- Token types ([Auth tokens](https://docs.sentry.io/account/auth-tokens/)):
  - **Organization tokens**: "designed to be used in CI environments and with Sentry CLI". Their permissions are fixed. `org:ci` covers "uploading source maps, creating releases, and managing code mappings" ([Permissions](https://docs.sentry.io/api/permissions/)). This is the right token for `SENTRY_AUTH_TOKEN` in the Netlify build.
  - **Internal integrations**: "should be used when you need full API access (which the organization tokens cannot grant)", with scopes you pick. This is the right token for the home-server poller.
  - **Personal tokens**: "bound to a user, and have access to all organizations and projects that user has access to".
- Scopes per endpoint used below: the sessions and events endpoints need `org:read`; listing issues needs `event:read`; retrieving or listing releases accepts `org:ci`, `project:read` or `project:releases` (each endpoint's "Scopes" section, linked in §4). **Poller token: an internal integration with Organization: Read, Project: Read, and Issue & Event: Read.**
- Rate limits apply per caller and endpoint, and "Polling the API for updates is likely to quickly trigger rate limiting" ([Rate limits](https://docs.sentry.io/api/ratelimits/)). Query once at the end of the observation window, not in a tight loop.

## 4. Sentry: release = commit SHA, and comparing releases

### Tagging releases with the SHA (already happens, almost for free)

- `@sentry/nextjs` 10.45.0 resolves the release at build time as `release.name ?? getSentryRelease() ?? git revision` ([source, `getFinalConfigObjectUtils.ts@10.45.0`](https://github.com/getsentry/sentry-javascript/blob/10.45.0/packages/nextjs/src/config/withSentryConfig/getFinalConfigObjectUtils.ts)). `getSentryRelease()` reads `SENTRY_RELEASE` first, then a list of CI variables that includes `process.env['COMMIT_REF']`, Netlify's ([source, `node-core/src/sdk/api.ts@10.45.0`](https://github.com/getsentry/sentry-javascript/blob/10.45.0/packages/node-core/src/sdk/api.ts)). On Netlify, with no `release.name` in `next.config.ts`, **the release is the full commit SHA**.
- The resolved name is written into `next.config` `env._sentryRelease` ([source, `buildTime.ts@10.45.0`](https://github.com/getsentry/sentry-javascript/blob/10.45.0/packages/nextjs/src/config/withSentryConfig/buildTime.ts)), and the server SDK defaults `release` to `process.env._sentryRelease` ([source, `server/index.ts@10.45.0`](https://github.com/getsentry/sentry-javascript/blob/10.45.0/packages/nextjs/src/server/index.ts)). Events are therefore tagged even if the release was never created through the API. "Sentry will automatically create a release entity in the system the first time it sees an event with that release ID" ([Next.js releases](https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/releases/)).
- Release creation, finalization and source-map upload at build time need an auth token. `release.create` and `release.finalize` default to `true` ([Next.js build options](https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/build/)). Whether `SENTRY_AUTH_TOKEN` is set in Netlify can't be seen from the repo.
- Environment: the server SDK defaults `environment` to `SENTRY_ENVIRONMENT || <Vercel env> || NODE_ENV` ([source, `server/index.ts@10.45.0`](https://github.com/getsentry/sentry-javascript/blob/10.45.0/packages/nextjs/src/server/index.ts)). On Netlify that gives `production` for deploy previews as well, so **filter by `release:<sha>`, not by environment**. Optionally, set `SENTRY_ENVIRONMENT` per Netlify deploy context.
- Optionally, record the deploy: `POST /api/0/organizations/{org}/releases/{version}/deploys/` with `environment` (required), `url`, `dateStarted` and `dateFinished`. Scopes: `org:ci`, `project:releases` and others ([Create a Deploy](https://docs.sentry.io/api/releases/create-a-deploy/)). That gives Sentry a "deployed at" timestamp to measure windows from.

### Session data exists

"JavaScript Browser SDKs track sessions by default", and "the Node.js-based SDKs are sending sessions", one per request. A session is `errored` if an exception was captured, and `crashed`/`unhandled` if an error reached the global handler ([Next.js releases](https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/releases/)).

### Endpoints for "new release vs predecessor"

All are `GET` on `https://de.sentry.io`:

| Need | Endpoint | Scopes | Source |
|---|---|---|---|
| Crash-free rate per release | `/api/0/organizations/stefanl/sessions/?field=crash_free_rate(session)&field=sum(session)&groupBy=release&query=release:<new> OR release:<old>&project=<id>&statsPeriod=1h` (minimum and default `interval` is `1h`; `groupBy` accepts `project`, `release`, `environment`, `session.status`; `includeSeries=0` drops the time series) | `org:read` | [Release health session stats](https://docs.sentry.io/api/releases/retrieve-release-health-session-statistics/) |
| Error count per release | `/api/0/organizations/stefanl/events/?dataset=errors&field=release&field=count()&field=count_unique(issue)&query=release:[<new>,<old>]&start=…&end=…&project=<id>` | `org:read` | [Explore events table](https://docs.sentry.io/api/explore/query-explore-events-in-table-format/) |
| Issues *introduced* by the new release | `/api/0/organizations/stefanl/issues/?query=firstRelease:<new>&statsPeriod=24h&project=<id>` (the default query is `is:unresolved`; pass your own `query`) | `event:read` | [List an organization's issues](https://docs.sentry.io/api/events/list-an-organizations-issues/) |
| Release summary with health | `/api/0/organizations/stefanl/releases/<sha>/?health=1&healthStatsPeriod=1h`. The response includes `newGroups`, `firstEvent`, `lastEvent`, and per project `healthData.{crashFreeSessions,crashFreeUsers,sessionsCrashed,sessionsErrored,totalSessions}` | `org:ci` / `project:read` / `project:releases` | [Retrieve an organization's release](https://docs.sentry.io/api/releases/retrieve-an-organizations-release/) |
| Predecessor | Keep `last_good_sha` yourself, which is more reliable. `…/releases/<sha>/previous-with-commits/` only finds releases that have commits attached | `org:ci` / `project:read` | [Previous release with commits](https://docs.sentry.io/api/releases/retrieve-an-organizations-previous-release-with-commits/) |

The query syntax in `query` follows [Sentry search](https://docs.sentry.io/concepts/search/) (the docs' example: `release:abc`).

**Judgment, not sourced:** URL Explainer's traffic is likely low. Over a short window, crash-free *rates* will be noisy or empty, so rely mainly on absolute signals: any new issue with `firstRelease:<new>`, or errors on the new release from the smoke test's own requests. Use the rate comparison only when `sum(session)` is large enough.

## 5. Diagnosing failed builds

- A failed deploy has `state: "error"` and an `error_message`. Its build has `done` and `error`. `admin_url` points to the UI [spec, `deploy`, `build`]. Failed and canceled deploys are kept 30 days (90 on paid plans) ([Manage deploys](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)).
- The REST spec has **no endpoint for reading a build log**. The only log route is `POST /builds/{build_id}/log` (`updateSiteBuildLog`, for writing; its body is `{message, error, section}` with section ∈ `initializing|building|deploying|cleanup|postprocessing`) [spec].
- The **CLI can read it**: `netlify logs --source deploy --deploy-id <id> --since 7d --json --auth <token>`. "`--deploy-id`: Show logs for a specific deploy by ID, including failed builds". `--json` emits JSON Lines. The same command also reads function, edge-function and server runtime logs (`--source`, `--function`, `--edge-function`, `--level`) ([CLI `logs`](https://cli.netlify.com/commands/logs/)). This is how the Autonomy system can turn a failed build into a Failure signal with the log attached.
- The deploy UI log is at `https://app.netlify.com/sites/SITE_NAME/deploys/DEPLOY_ID` ([Deploy overview](https://docs.netlify.com/deploy/deploy-overview/)).

## Recommended flow

The flow is ordered to minimize time-to-detect and to keep every rollback reversible. Each step names its API calls; the reasoning is in the sections above.

**State the poller keeps:** `last_good_deploy_id` and `last_good_sha` (the most recent deploy that passed the smoke test), plus the current mode (`auto` or `locked`).

0. **One-time setup.** Confirm the production branch via `getSite().build_settings.repo_branch`. Set `SENTRY_AUTH_TOKEN` (an org token, `org:ci`) in Netlify so releases are created with source maps. Create a Netlify PAT with an expiry and a Sentry internal-integration token (read-only) on the home server. Add a tiny version endpoint (for example, `/api/version` returning the build's `COMMIT_REF`, inlined at build time). This is a recommendation: nothing on Netlify exposes the served deploy's SHA in a documented response header, and a CDN-cache surprise after a rollback is otherwise invisible.
1. **Detect.** After merging SHA X, poll every 20 s (stop after about 20 min): `GET /sites/{id}/builds?sha=X` gives `deploy_id`, then `GET /deploys/{deploy_id}` until `state ∈ {ready, error}`.
   - `error`: run `netlify logs --source deploy --deploy-id … --json` and raise a Failure signal. Production is untouched, because the failed deploy never published.
   - `ready`: wait until `getSite().published_deploy.id == deploy_id`. If a newer merge's deploy became published first, judge that one instead.
2. **Smoke (synthetic).** Hit both the permalink (`deploy_ssl_url`: immutable, bypasses skew protection) and `https://url-explainer.com` with a cache-busting query:
   - the home page returns 200
   - a known Share link `/s/<data>` returns 200 and the expected text
   - `/s/<data>/og` returns 200 with `content-type: image/png`
   - `/robots.txt` and `/sitemap.xml` return 200
   - `/api/version` on the production domain equals X
3. **Smoke (Sentry).** After an observation window (for example 15 min, measured from `published_at`), query `issues?query=firstRelease:X` and `events?dataset=errors&query=release:[X,last_good_sha]`, plus `sessions` grouped by release once there is enough volume. "Bad" means: any synthetic check fails, or any new unhandled issue appears in X, or (with enough sessions) crash-free sessions drop clearly below last-good.
4. **Pass.** Set `last_good_* := X`. If mode is `locked`, unlock as described in §2.
5. **Rollback.**
   1. Check that `GET /sites/{id}/deploys/{last_good_deploy_id}` still exists (retention).
   2. Call `POST /deploys/{last_good_deploy_id}/lock`, which publishes the last good deploy and freezes auto-publishing in one call. Set mode `locked`.
   3. Verify that `getSite().published_deploy.id == last_good_deploy_id`, that `locked` is true, and that `/api/version` equals `last_good_sha`.
   4. Re-run the synthetic smoke.
   5. Raise a Failure signal with the evidence. The fix (usually a revert of X) goes through the normal Gates.
6. **Roll forward after the fix.** While locked, the fix commit F builds to `ready` but does not publish. Smoke F on its permalink. If it passes, call `POST /deploys/{F}/lock` and then `POST /deploys/{F}/unlock`. Verify `published_deploy.id == F` and `locked == false`, then continue from step 3 for F.

**Option to consider (not decided):** stay locked permanently and promote each deploy with `POST /deploys/{id}/lock` only after it passes the permalink smoke. Bad builds would then never reach the production domain. Rollback stays the same call, and step 5 becomes the fallback for problems that only real traffic reveals. Its costs: smoke runs on `*.netlify.app` rather than the real domain, and it changes ADR 0001's "deploy, then roll back" shape, so it would need its own ADR.
