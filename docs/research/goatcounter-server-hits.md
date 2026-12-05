# Can GoatCounter's count API record hits without visitor IP or user agent?

Research for [#16](https://github.com/slangben/url-explainer/issues/16). Researched 2026-12-05.

Sources:

- GoatCounter source at commit `c031008` ([arp242/goatcounter](https://github.com/arp242/goatcounter/tree/c031008a8d28c85b36708824f23b28957e7ed262)). The rendered [API docs](https://www.goatcounter.com/help/api) say little about the count fields, so the claims below come from the code.
- Next.js docs and the Next.js `v16.1.7` source (the version this repo pins).
- Netlify docs.
- A local `next build` and `next start` of this repo at `ce9c25b`.

## Short answer

Yes, but not with `no_sessions` alone. Send each hit with **`no_sessions: true` and a random per-request `session` string** (for example `crypto.randomUUID()`), and never send `ip` or `user_agent`.

- **Why `no_sessions` alone is not enough.** All hits with no IP, no UA and no session share one in-memory session per site. GoatCounter's dashboard only counts a session's first visit to each path, so each label path would show about **one** visitor and then stop growing.
- **Token permission:** "Record pageviews" (`APIPermCount`).
- **Limits:** at most 500 hits per request, and 60 requests per 120 s.
- **Sending after the response:** `after()` from `next/server` works on Netlify, and the edge OG route actually runs as a Node function there.
- **CDN caching:** neither `/s/[data]` nor `/s/[data]/og` is cached by the Netlify CDN as the code stands. Every request reaches the function, so none go uncounted. Adding cache headers later would change this.

## 1. Hits without IP or user agent

`POST /api/v0/count` takes `{ no_sessions, filter, hits: [...] }`. Each hit can carry `path`, `title`, `event`, `ref`, `size`, `query`, `bot`, `user_agent`, `location`, `language`, `ip`, `created_at` and `session`. Only `path` is required ([`handlers/api.go` L436-L532](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L436-L532)).

How the handler picks a session for each hit ([`handlers/api.go` L628-L636](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L628-L636)):

```go
switch {
case a.Session != "":
    hit.UserSessionID = a.Session
case hit.UserAgentHeader != "" && a.IP != "":
    // Handle as usual in memstore.
case !args.NoSessions:
    errs[i] = "session or browser/IP not set; use no_sessions if you don't want to track unique visits"
    continue
}
```

- A hit with no session, no UA and no IP is **rejected** unless `no_sessions: true` is set.
- `no_sessions` does **not** set the hit's internal `NoSession` flag. The only code that reads that flag is memstore ([`memstore.go` L295-L301](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/memstore.go#L295-L301)). So the hit still goes through session assignment.
- If no session is given, `ms.session()` builds the session key from UA, IP and site ID: `fmt.Sprintf("%s-%s-%d", ua, remoteAddr, siteID)` ([`memstore.go` L380-L384](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/memstore.go#L380-L384)). With UA and IP empty, every server-side hit gets the same key, `--<siteID>`, and so **the same session**.
- A session is evicted only after 8 h without activity (`SessionTime = 8 * time.Hour`, [`memstore.go` L342-L368](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/memstore.go#L342-L368)). Every new hit refreshes "last seen", so this shared session effectively never expires while there is traffic.
- Dashboard counts come from `hit_counts`, which increments only when `h.FirstVisit` is true ([`cron/hit_count.go` L33-L35](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/cron/hit_count.go#L33-L35); the dashboard reads `hit_counts`, see [`db/query/hit_list.List.sql`](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/db/query/hit_list.List.sql)). `FirstVisit` is true only the first time a session sees a path. With one shared session, `/s/:v2` would count once and then stay flat.

**The fix is a random `session` per request.** GoatCounter's own comment on the field says it "will not be stored in the database as the sessionID … they're just used as a unique grouping identifier" ([`handlers/api.go` L510-L517](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L509-L517)). A fresh UUID per request contains no personal data. It makes every hit a first visit, so the dashboard number becomes "requests per label path". Do not derive the session from the IP or UA, even hashed: that would bring back the data we are avoiding.

The alternative is to turn off "Sessions" in the site settings. Then `FirstVisit` is always true ([`memstore.go` L299-L301](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/memstore.go#L299-L301)). But that setting is site-wide and also changes how the browser `count.js` hits are counted, so the random session is the better choice.

Other things that happen when there is no UA or IP:

- **Bot detection is skipped.** `isbot` only runs when `user_agent` is non-empty ([`handlers/api.go` L622-L626](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L622-L626)). Hits with `bot > 0` go to a separate bot table and are not counted ([`memstore.go` L222-L226](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/memstore.go#L222-L226)). Requests to `/s/[data]/og` come almost entirely from link-preview crawlers (Slackbot, Twitterbot and so on), so without a UA they will all be counted as human. If we want to tell them apart, we can classify the UA **inside our own function** and send only the numeric `bot` hint. The UA itself never leaves Netlify. Whether to count crawler fetches is a product decision: they are a decent proxy for "link was shared to a platform".
- **No location.** The country is looked up from `ip` only when `location` is empty ([`handlers/api.go` L590-L592](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L590-L592)). We get no country data unless we send a `location` code ourselves.
- **`filter` defaults to `["ip"]`**, which matters only when `ip` is set. It does no harm here.
- **`created_at`** defaults to now ([`hit.go` L180-L182](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/hit.go#L180-L182)). It may be in the past but not more than 5 s in the future ([`hit.go` L309-L312](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/hit.go#L309-L312)).
- **Path handling.** Pageview paths are normalized to `"/" + strings.Trim(path, "/")` ([`hit.go` L78-L89](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/hit.go#L78-L89)), so `/s/:v2` and `/s/:v2/og` are kept as written. With `event: true` the leading `/` is stripped instead.

Example body:

```json
{ "no_sessions": true,
  "hits": [{ "path": "/s/:v2/og", "session": "3f1c…random-uuid" }] }
```

## 2. API key permission

- Send the key as `Authorization: Bearer <token>` with `Content-Type: application/json` ([API docs](https://www.goatcounter.com/help/api)). The middleware also enforces `application/json` ([`handlers/api.go` L72-L74](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L72-L74)).
- The count endpoint checks for `APIPermCount` ([`handlers/api.go` L551](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L551)). In the UI this permission is labelled **"Record pageviews"** ([`api_token.go` L62-L67](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/api_token.go#L62-L67)).
- Create a token with only this permission. A missing or wrong key returns 401; a key without the permission returns 403.
- Store the token as a Netlify environment variable. It is server-only and must never get a `NEXT_PUBLIC_` prefix.

## 3. Rate limits and batching

- **Batch size:** 1 to 500 hits per request. An empty batch returns 400 `"no hits"`, and more than 500 returns 400 ([`handlers/api.go` L534-L569](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L534-L569)).
- **Partial failure:** errors come back as `{"errors": {"<index>": "msg"}}` with status 400. Hits that are not listed were accepted and "shouldn't be sent again". On success the response is `202 Accepted`. Accepted hits are buffered and written to the database every 10 s, so they appear on the dashboard with a short delay.
- **Rate limit for `/api/v0/count`:** its own bucket, `APICount: mustNewMem(60, 120*time.Second)`, which is **60 requests per 120 s** ([`handlers/handlers.go` L37-L45](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/handlers.go#L37-L45), selected in [`handlers/api.go` L75-L84](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/api.go#L75-L84)).
  - The public docs say "4 requests per second". That figure is the general `API` bucket, not the count bucket.
  - Self-hosted instances can change the limit with `-ratelimit api-count:N/S`.
  - Responses carry `X-Rate-Limit-Limit`, `X-Rate-Limit-Remaining` and `X-Rate-Limit-Reset`.
- **The rate limit is keyed on `r.RemoteAddr`, not on the token** ([`handlers/mw.go` L422-L436](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/mw.go#L422-L436)). For our calls that is the address of whichever Netlify function instance sends the request. Function egress IPs may be shared, so we could hit the limit sooner than our own traffic suggests (not verified for goatcounter.com).
- **What this means for us:** one request per page view is fine at current traffic (60 per 2 min is about 0.5 req/s per egress IP). The send must still be fire-and-forget. A 429 or 400 must never affect the user's response; log it to Sentry. Batching across invocations would need shared state that serverless functions don't have, so it is not worth it at this scale.

## 4. Sending after the response: `after()` and `waitUntil` on Netlify

- `after(cb)` from `next/server` is stable since Next.js 15.1. It works in Server Components (including `generateMetadata`) and Route Handlers. On serverless hosts it relies on the platform's `waitUntil`, exposed through `globalThis[Symbol.for('@next/request-context')]`. It is best-effort: there are no retries, and it stops at `maxDuration` ([Next.js `after` docs](https://nextjs.org/docs/app/api-reference/functions/after)).
- Netlify's Next.js adapter (OpenNext) lists "asynchronous work with `next/after` ✓ Full Support" ([Netlify Next.js overview](https://docs.netlify.com/frameworks/next-js/overview/)).
- **The edge OG route does not run at the edge on Netlify.** "SSR pages using the edge runtime run in your functions region with the Node.js runtime, rather than in edge locations." Only middleware runs as a Netlify Edge Function (same page). `app/s/[data]/og/route.tsx` declares `runtime = "edge"`, but on Netlify it is a regular function, and `after()` works there just as in the page.
- **In the page:** call `after()` in `SharePage` or `generateMetadata`. Compute the label path before calling it. Calling `headers()` inside the callback throws in Server Components, and we don't need headers anyway.
- **In the route handler:** call `after(() => fetch(...))` before `return new ImageResponse(...)`.
- One caveat: `after()` in a static page runs at build time. That does not apply here, since both routes build as dynamic (see below).

## 5. Do CDN caching headers hide requests from the function?

**Not today.** The local production build (`next build`, Next 16.1.7) marks both routes as dynamic:

```
├ ƒ /s/[data]
├ ƒ /s/[data]/og
⚠ Using edge runtime on a page currently disables static generation for that page
```

The headers that `next start` sends:

| Route | `Cache-Control` |
| --- | --- |
| `/s/abc` | `private, no-cache, no-store, max-age=0, must-revalidate` |
| `/s/abc/og` | `public, max-age=0, must-revalidate` (the `ImageResponse` default in production; [next.js `image-response.ts` L47-L53 @ v16.1.7](https://github.com/vercel/next.js/blob/v16.1.7/packages/next/src/server/og/image-response.ts#L47-L53)) |

Netlify does not cache function responses by default. It caches one only when `Cache-Control`, `CDN-Cache-Control` or `Netlify-CDN-Cache-Control` allows a shared cache with a positive `s-maxage` or `max-age`. `private` and `no-store` mean no CDN caching ([Netlify caching docs](https://docs.netlify.com/platform/caching/)). Neither route qualifies, so **every request invokes the function and can be counted**. The repo has no `netlify.toml` and `next.config.ts` sets no headers, so nothing overrides this.

What would change it:

- Adding `generateStaticParams`, `revalidate`/ISR, `'use cache'`/Cache Components, or a long `Cache-Control` on the `ImageResponse` (a common OG optimization).
- Any of these makes the Netlify CDN (and, for ISR, the durable cache) answer repeat requests without calling the function. From then on the server-side count becomes "cache misses", not requests.
- If OG caching is ever added, count the OG fetch somewhere that is not cached, or accept the undercount.
- Social platforms also cache OG images on their side (Slack, X and Facebook fetch once per URL and reuse it). So even today, `/s/:v2/og` counts **unfurls by a platform**, not views of the shared link.

## Related observation

The root layout loads `count.js`, so the browser already records a hit for every `/s/<data>` page view under its **real path**, with the encoded URL in it. Server-side `/s/:v2` hits would be a second, differently-pathed count of the same view. A follow-up should decide whether to suppress the client hit on share pages (for example with `data-goatcounter-settings='{"no_onload": true}'`, or a custom `path` in the `count.js` config) so the two don't double count, and so the encoded URL doesn't end up in GoatCounter.

## Open questions

- How goatcounter.com derives `RemoteAddr` behind its proxy, and so whether Netlify egress IPs share a rate-limit bucket with other sites. Not determined from the source alone.
- Whether to count crawler fetches of the OG route, or send a `bot` hint classified locally.
