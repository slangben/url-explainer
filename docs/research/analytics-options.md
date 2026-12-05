# Analytics options for url-explainer.com

Researched: 2026-12-05. Every claim links to the primary source it comes from (vendor docs, pricing pages, API specs, source code). Prices and limits change, so re-check the linked page before you act on a number.

## The question

The owner wants analytics that are privacy-first: no cookies, no consent banner, and aggregate data only (GDPR, owner in the EU). Which option fits best?

Requirements, as given:

1. Cookieless, and arguably no consent banner needed under GDPR.
2. Per-path pageviews. In particular, share-page views grouped by share link format.
3. Custom events, to replace the current `data-goatcounter-click` events.
4. A read API that an autonomous agent can query headlessly for weekly reports.
5. Low cost for a small site.
6. Resistance to ad blockers, or a supported way to proxy.
7. Low effort to migrate from GoatCounter.

Self-hosting on a home server is an infrastructure change, so it is an **Ask** for the owner. It is never a default.

## Repo context

- GoatCounter loads from `gc.zgo.at/count.js` and reports to `slangben.goatcounter.com`. See `app/layout.tsx` (script tag in `<head>`).
- There are 8 click events, all declared with `data-goatcounter-click`, in `app/components/UrlEditor.tsx`, `app/s/[data]/CopyButton.tsx` and `app/s/[data]/page.tsx`.
- Share pages live at `/s/<data>`. `<data>` is URL-safe base64 of either a v2 JSON payload `{"v":2,"url":…,"segments":[…]}` or a legacy plain URL (`app/lib/encoding.ts`, `decodeBreakdown` in `app/s/[data]/page.tsx`). So:
  - **The share link format cannot be read from the path.** You only learn it by decoding `<data>`. Grouping "by format" therefore needs the page to report a label, either a normalised path or a custom property, whichever tool is chosen.
  - Path cardinality is unbounded (one path per shared URL), and paths can be long because v2 embeds every segment description.
  - Share pages set `<link rel="canonical" href="https://url-explainer.com/s/<data>">`, which matters for GoatCounter (see below).
- `GLOSSARY.md` and `docs/adr/` do not exist on `main` yet, so there was no project vocabulary to align with.

## Summary table

| | GoatCounter (hosted, current) | Plausible Cloud | Umami Cloud | Netlify Web Analytics | Pirsch | Cloudflare Web Analytics |
|---|---|---|---|---|---|---|
| Cookies | None [1] | None [10] | None [20] | None, server logs [27] | None [31] | Not stated; "does not collect … personal data" [33] |
| Visitor ID | in-memory hash(site, UA, IP), 8 h, never stored [2] | hash(daily salt, domain, IP, UA), salt deleted every 24 h [10] | hash(website, IP, UA, salt), salt rotates **monthly** [20] | distinct IP per day [27] | hash(IP, UA, salt), salt rotated daily [31] | n/a |
| Data location | Not stated on pages read | EU, EU-owned infra [10][12] | US or EU region [22]; subprocessors mostly US [23] | Netlify (US company) | Hetzner subprocessor [31] | Cloudflare (US) |
| Per-path pageviews | Yes; path overridable in JS [4] | Yes; custom URL via manual pageview [11] | Yes; `url` overridable in `umami.track` [19] | Top pages only, from logs [26][27] | Yes [30] | Yes [33] |
| Custom props on a pageview | No (path/title/event only) [4][5] | Yes, **Business plan only** [13] | Yes (event data) [18] | No | Event metadata [30] | No [34] |
| Custom events | Yes, `data-goatcounter-click` (in use) [5] | Yes, CSS class or JS; a goal must exist [15] | Yes, `data-umami-event` [18] | No mention [26] | Yes [29] | "Not yet" [34] |
| Read API | Yes, free; Bearer; 4 req/s [6] | Stats API v2, **Business plan only**; 600 req/h [9] | API **Pro plan only**; 50 calls / 15 s per key [21][24] | No analytics endpoints in Netlify's public OpenAPI [28] | Yes; OAuth client credentials [30] | GraphQL (sampled) [34] |
| Cheapest plan that meets every requirement | Free, donation-supported [7] | Business, $19/mo at 10k pageviews [12] | Pro, $20/mo [21] | n/a (no events or API) | Standard, $6/mo at 10k pageviews [29] | n/a (no events) |
| Ad blockers | Most block goatcounter.com, roughly a third of pageviews lost (author's estimate); custom domain doesn't help [8] | Documented first-party proxy, including Netlify `_redirects` [14][16] | Documented proxy through `data-host-url` [25] | Server-side, not blockable [26] | not researched | not researched |
| Migration effort | None | Medium | Medium | Low, but loses events | Medium | Low, but loses events |

## Per-option findings

### GoatCounter (current, hosted)

- **Privacy:** no cookies or unique identifiers, and it "doesn't need a GDPR notice" [1]. Sessions are `concat(siteID, User-Agent, IP)` held in memory for 8 hours, mapped to a random UUID. "The IP address and User-Agent are never stored to the database or disk" [2]. The author's GDPR reasoning: no PII collected, plus legitimate interest; "I am not a lawyer" [3].
- **By default it counts visits, not pageviews.** A reload or a return to the same path within the session is one visit. You can turn this off in site settings [2].
- **Per-path and path normalisation:**
  - The path can be overridden with `window.goatcounter = { path: … }` set before `count.js` loads. A callback works too, and returning `null` from the callback skips the pageview [4][41].
  - `count.js` honours a same-domain `<link rel="canonical">` as the path [41][5]. Share pages already set a canonical equal to their own `/s/<data>` URL, so this changes nothing today. But it means a normalised canonical would also change SEO, so normalise through `window.goatcounter.path`, not through the canonical.
  - **The server rejects paths longer than 2048 characters** (`v.Len("path", h.Path, 1, 2048)`) [37]. Long v2 share links can exceed that, so those pageviews are probably being lost today. That is one more reason to normalise.
  - There are **no custom properties.** Hit fields are path, title, referrer, event, query, location, language, etc. [38]. To group by share format, the format must be encoded into the path, e.g. `/s/:v2` and `/s/:legacy`.
- **Events:**
  - `data-goatcounter-click="name"` binds automatically, or you call `goatcounter.count({path, event: true})` [5].
  - "There is currently no real way to record the path with the event". The suggested workaround is to put the path into the event name [5].
- **Read API:**
  - Endpoint: `https://<code>.goatcounter.com/api/v0`, with `Authorization: Bearer <key>`. The key is created in the dashboard [6].
  - Rate limit: 4 requests per second, reported in `X-Rate-Limit-*` headers [6].
  - Stats endpoints: `/api/v0/stats/total`, `/api/v0/stats/hits` (per path), `/api/v0/stats/hits/{path_id}` (referrers), `/api/v0/stats/{page}` (browsers, systems, etc.), `/api/v0/paths`, and a CSV export [6].
  - `/stats/hits` takes `start`, `end`, `limit`, `include_paths`, `exclude_paths` and `path_by_name` [36]. There is no prefix or regex filter, so with un-normalised `/s/<data>` paths an agent would have to page through every path. With normalised paths, a single `include_paths=/s/:v2,/s/:legacy&path_by_name=true` call is enough [36].
  - The API is unversioned (`v0`) and breaking changes are "not expected but may occur" [6].
- **Cost:** "offered for free for reasonable public usage", with personal and small-to-medium business use explicitly fine. It is donation-supported [7]. There is no paid plan and no SLA.
- **Ad blockers:** "Most of them block goatcounter.com". The author estimates about a third of pageviews are missed. A custom domain "will not prevent adblockers from recognizing GoatCounter". The documented remedies are self-hosting or log import [8]. You can host `count.js` yourself [39], but beacons still go to `*.goatcounter.com`. A same-origin reverse proxy of `/count` is not documented.
- **Self-hosting** (Ask): open source, and the self-hosted copy serves nothing from goatcounter.com, so ad blockers won't block it [8][7].

### Plausible (Cloud, and Community Edition)

- **Privacy:** "We do not use cookies, browser cache or local storage to identify visitors". The daily salt is deleted every 24 hours, and data is processed and stored in the EU on infrastructure owned by European companies [10][12]. "By using Plausible, you do not need cookie banners" [10].
- **Per-path and normalisation:**
  - Turn off auto pageviews (`autoCapturePageviews: false`), then call `plausible('pageview', { url: normalizedUrl() })` [11].
  - Custom properties (up to 30 per event, values up to 2000 characters) can be attached to pageviews and events. They are a **Business plan feature** [13].
  - The Stats API supports `event:page` and `event:props:<name>` dimensions, plus `contains` and `matches` filters with RE2 regex [9]. So `event:page matches ^/s/` would work even without normalisation.
- **Events:** CSS class `plausible-event-name=Share+URL+clicked` or `plausible('Name', {props})`. A goal with the same name must be created in site settings [15]. Goals and custom events are on every plan, Starter included [12].
- **Read API (Stats API v2):**
  - `POST https://plausible.io/api/v2/query` with a Bearer key scoped to the team [9].
  - Rate limit: "600 requests per hour", shared across the whole team [9].
  - It is **a Business plan feature** [9][12].
- **Cost:** Starter $9, Growth $14, Business $19 per month at the 10k-pageview tier. Only Business includes the Stats API and custom properties [12]. Custom events count as billable pageviews [15]. There is a 30-day free trial with no card [12].
- **Ad blockers:** The proxy docs estimate missed visitors "between 5% and 25%" without a proxy [14]. There is an official Netlify recipe: two `_redirects` rules proxying the script and `/api/event`. It warns against path names containing "analytics", "stats" or "plausible" [16].
- **Community Edition** (Ask):
  - AGPLv3, released twice a year [17].
  - Needs Docker plus ClickHouse, a CPU with SSE 4.2 or NEON, and at least 2 GB of RAM recommended [35].
  - Funnels, Sites API and SSO are Cloud-only [17]. The comparison page lists the Stats API only under Cloud [40].

### Umami (Cloud, and self-hosted)

- **Privacy:** the session ID is a hash of website ID, IP, User-Agent and a rotating salt. IP is "not stored", and activity is grouped "without cookies". **The salt rotates monthly by default**, so visitors can be linked for up to a month, which is weaker than the 24-hour schemes. Self-hosters can change it with `SALT_ROTATION` [20]. Umami says this "is not a guarantee of absolute anonymity" [20].
- **Hosting:** the Cloud API accepts an `/eu` or `/us` region prefix [22]. Most listed subprocessors are US companies (AWS, Cloudflare, Vercel, etc.), with Hetzner (EU) and ClickHouse (USA/EU) the exceptions [23].
- **Per-path and normalisation:**
  - `umami.track(props => ({...props, url: '/s/:v2'}))` overrides the URL [19].
  - `data-before-send` can rewrite or cancel any payload [42].
  - Stored URL paths are truncated to 500 characters (`truncateString(urlPath, FIELD_LENGTH.url)`) [43].
- **Events:** `data-umami-event="Name"` plus `data-umami-event-*` attributes for data. This is a near one-to-one rename of `data-goatcounter-click`. Event names are limited to 50 characters [18].
- **Read API:**
  - Cloud: `https://api.umami.is/v1` with an API key as Bearer, "limited to 50 calls every 15 seconds" [22].
  - Self-hosted: `/api` with login auth [24].
  - The metrics endpoint takes `type=path|event|…` and filter values with operator prefixes: `eq`, `c` (contains), `re` (regex) and others [44][45].
  - **API access is only on Pro**. The Hobby comparison marks it "No" [21].
- **Cost:** Hobby is free (100k events/month, 6-month retention, no API). Pro is $20/month (1M events, 2-year retention, API) [21].
- **Ad blockers:** the Cloud proxy works by setting `data-host-url` to your own domain and forwarding. Self-hosters can rename the script (`TRACKER_SCRIPT_NAME`) and the endpoint (`COLLECT_API_ENDPOINT`) [25].
- **Self-hosting** (Ask): MIT licence [46]. Needs Node ≥ 20.19 and PostgreSQL ≥ 12.14. A Docker Compose file is shipped [47].

### Netlify Web Analytics

- **How it works:** "Server-side data collection … complies with the GDPR, has no impact on site performance, is not stopped by ad blockers" [26]. It is built from CDN server logs with no cookies. Unique visitors are distinct IPs per day [27].
- **What it shows:** Pageviews, Unique visitors, Top locations, Top pages, Top 404s, Top sources and Bandwidth. There is **no mention of custom events** [26].
- **Retention:** under credit-based plans, web analytics is "Available for current/past day" (Free), "past 24 hours" (Personal) or "past 30 days" (Pro) [32]. On legacy plans it was a paid per-site add-on priced by pageviews [48][49].
- **No read API:** Netlify's public OpenAPI spec has no analytics endpoints. A search of `swagger.json` for "analytic" finds nothing [28].
- **Verdict:** it fails the events and API requirements. At most a sanity check on blocker loss, but only with 30-day retention on Pro.

### Pirsch (other strong cookieless candidate)

- **Privacy:** "We do not use cookies". The fingerprint is a hash of IP, UA and a salt "rotated once per day". It claims GDPR, CCPA and PECR compliance and offers a DPA. Hetzner is a subprocessor [31].
- **Cost:** Standard is $6/month at 10k pageviews, with "Events & Conversion Goals", "RESTful API & SDKs" and unlimited retention. Custom events count toward the pageview limit. There is a 30-day trial [29].
- **API (v1):**
  - Get a token from `client_id`/`client_secret` at `POST https://api.pirsch.io/api/v1/token`, then send it as Bearer [30].
  - Endpoints include `/api/v1/statistics/page`, `/statistics/events`, `/statistics/event/meta`. The `path` filter supports `~` (contains), and `pattern` takes an RE2 regex to filter and group pages [30].
  - API v2 is expected at the end of 2026 [50].
  - Rate limits are not stated in the part of the v1 page that was read [30].
- Ad-blocker behaviour and path-override API were not researched in depth.

### Cloudflare Web Analytics (considered, rejected)

- It is free and "does not collect or use your visitors' personal data" [33].
- **No custom events** ("Not yet"). Results are sampled, and data is accessible for six months [34].
- It fails the events requirement, and sampling makes low-traffic per-path counts unreliable [34].

## Recommendation

**Keep GoatCounter (hosted). Fix how share pages report to it. Don't migrate now.** Plausible Cloud Business is the upgrade path if the agent later needs custom properties or better ad-blocker resistance.

Why this fits:

1. **It already meets the privacy requirement.** No cookies, no stored IP or UA, aggregate-only storage, and a documented no-consent-notice rationale [1][2][3].
2. **It is the only option with a free read API.**
   - GoatCounter: Bearer token, 4 req/s [6].
   - Plausible: Stats API needs Business, $19/month [9][12].
   - Umami: API needs Pro, $20/month [21].
   - Netlify: no analytics API [28].
   - Pirsch: cheapest paid API, $6/month [29].
3. **Share-format grouping works without custom properties.**
   - Set `window.goatcounter.path` on share pages to a normalised label such as `/s/:v2` or `/s/:legacy`, before `count.js` loads [4][41]. The decode logic already exists in `app/lib/encoding.ts`.
   - This also stops share pageviews hitting the 2048-character path limit [37].
   - It reduces the weekly report to one `/api/v0/stats/hits?path_by_name=true&include_paths=/s/:v2,/s/:legacy` call [36].
4. **Migration effort is zero.** The 8 `data-goatcounter-click` events keep working [5].

Known costs of this choice, for the owner to weigh:

- **Ad blockers:** about a third of pageviews are missed, by the GoatCounter author's estimate [8]. Hosted GoatCounter has no supported first-party proxy [8]. Remedies:
  - Self-host GoatCounter (an Ask) [8].
  - Move to Plausible Business with its documented Netlify proxy [16].
- **No SLA and an unversioned API:** the service is free and donation-run [7], and the API is `v0` [6].
- **No properties on events:** events can't carry the page path except inside the event name [5].

When to switch to Plausible Cloud Business ($19/month):

- if blocker loss matters, or
- if reports need properties such as per-event share format or regex queries.

Plausible is EU-hosted [10], has 24-hour salts [10], a documented Netlify proxy [16], RE2 filters in the API [9] and custom properties [13].

Pirsch ($6/month) is the cheaper paid alternative with a regex-capable API [29][30]. It is less documented for this use case.

Umami's monthly salt [20] and mostly-US subprocessors [23] fit the privacy-first brief less well. Netlify and Cloudflare fail the events requirement [26][34].

## Sources

1. GoatCounter home (features, privacy, pricing): https://www.goatcounter.com/
2. GoatCounter, Sessions and visitors: https://www.goatcounter.com/help/sessions
3. GoatCounter, GDPR consent notices: https://www.goatcounter.com/help/gdpr
4. GoatCounter, JavaScript API: https://www.goatcounter.com/help/js
5. GoatCounter, Events: https://www.goatcounter.com/help/events
6. GoatCounter, JSON API: https://www.goatcounter.com/help/api
7. GoatCounter home, "Pricing" section: https://www.goatcounter.com/
8. GoatCounter, FAQ (ad blockers, custom domains): https://www.goatcounter.com/help/faq
9. Plausible, Stats API: https://plausible.io/docs/stats-api
10. Plausible, Data policy: https://plausible.io/data-policy
11. Plausible, Custom locations: https://plausible.io/docs/custom-locations
12. Plausible, Pricing: https://plausible.io/#pricing
13. Plausible, Custom properties: https://plausible.io/docs/custom-props/introduction
14. Plausible, Proxy introduction: https://plausible.io/docs/proxy/introduction
15. Plausible, Custom event goals: https://plausible.io/docs/custom-event-goals
16. Plausible, Netlify proxy guide: https://plausible.io/docs/proxy/guides/netlify
17. Plausible, Self-hosting: https://plausible.io/docs/self-hosting
18. Umami, Track events: https://docs.umami.is/docs/track-events
19. Umami, Tracker functions: https://docs.umami.is/docs/tracker-functions
20. Umami, Metric definitions: https://docs.umami.is/docs/metric-definitions
21. Umami, Pricing: https://umami.is/pricing
22. Umami, Cloud API key: https://docs.umami.is/docs/cloud/api-key
23. Umami, Subprocessors: https://umami.is/subprocessors
24. Umami, API: https://docs.umami.is/docs/api
25. Umami, Bypass ad blockers: https://docs.umami.is/docs/bypass-ad-blockers
26. Netlify, Web Analytics overview: https://docs.netlify.com/manage/monitoring/web-analytics/overview/
27. Netlify, How Web Analytics works: https://docs.netlify.com/manage/monitoring/web-analytics/how-web-analytics-works/
28. Netlify public OpenAPI spec (no analytics endpoints): https://open-api.netlify.com/swagger.json
29. Pirsch, Pricing: https://pirsch.io/pricing
30. Pirsch, API v1: https://docs.pirsch.io/api-sdks/api-v1
31. Pirsch, Privacy: https://docs.pirsch.io/privacy
32. Netlify, Credit-based pricing plans: https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans
33. Cloudflare Web Analytics, About: https://developers.cloudflare.com/web-analytics/about/
34. Cloudflare Web Analytics, FAQ: https://developers.cloudflare.com/web-analytics/faq/
35. Plausible Community Edition repository: https://github.com/plausible/community-edition
36. GoatCounter OpenAPI spec: https://www.goatcounter.com/api.json
37. GoatCounter source, `hit.go` path length validation: https://github.com/arp242/goatcounter/blob/master/hit.go#L319
38. GoatCounter OpenAPI spec, `APICountRequestHit` definition: https://www.goatcounter.com/api.json
39. GoatCounter, Host count.js somewhere else: https://www.goatcounter.com/help/countjs-host
40. Plausible, Self-hosted vs Cloud: https://plausible.io/self-hosted-web-analytics
41. GoatCounter, Control the path that's sent: https://www.goatcounter.com/help/path
42. Umami, Tracker configuration: https://docs.umami.is/docs/tracker-configuration
43. Umami source, `saveEvent.ts`: https://github.com/umami-software/umami/blob/master/src/queries/sql/events/saveEvent.ts
44. Umami source, metrics route: https://github.com/umami-software/umami/blob/master/src/app/api/websites/%5BwebsiteId%5D/metrics/route.ts
45. Umami source, `constants.ts` (`OPERATORS`, `FIELD_LENGTH`): https://github.com/umami-software/umami/blob/master/src/lib/constants.ts
46. Umami licence: https://github.com/umami-software/umami/blob/master/LICENSE
47. Umami, Install: https://docs.umami.is/docs/install
48. Netlify, Legacy pricing plans: https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-legacy-plans/legacy-pricing-plans/
49. Netlify, Web Analytics usage and billing: https://docs.netlify.com/manage/monitoring/web-analytics/usage-and-billing/
50. Pirsch, API (v2 status): https://docs.pirsch.io/api-sdks/api
