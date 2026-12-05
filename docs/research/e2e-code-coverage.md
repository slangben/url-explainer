# E2E code coverage for Next.js 16 (browser and server) from Playwright

Research note, 2026-12-05. It answers this question: how can the coverage **Gate** (see `GLOSSARY.md` on the `wayfinder/charting` branch) measure **100% line and branch coverage** of `app/**` from Playwright e2e runs against `next build && next start` on a local Linux machine, with a reviewed exclusion list?

Sources are numbered [S1]..[S22] and listed at the end. **[SPIKE]** marks something observed in the spike described in section 6.

---

## TL;DR

- **Use native V8 coverage. Do not instrument with Istanbul.** Collect it from three places, then merge it with **monocart-coverage-reports (MCR)**:
  1. **Browser:** Playwright `page.coverage` (Chromium only) [S1].
  2. **Runtime server:** `NODE_V8_COVERAGE` on the `next start` process [S4]. This also covers the `runtime = "edge"` OG route, because `next start` runs edge code in a Node `vm` context inside the same process [S9][SPIKE].
  3. **Build-time server:** `NODE_V8_COVERAGE` on `next build`. Static pages (`/`, `robots.ts`, `sitemap.ts`) run their server code only while being prerendered at build time [SPIKE].
- **Turn on source maps for the coverage build:** `productionBrowserSourceMaps: true` [S10] (Turbopack's build default for `turbopackSourceMaps` follows it [S12]), plus `experimental.serverSourceMaps: true` [S11]. MCR maps the minified Turbopack chunks back to `app/**/*.ts(x)` [SPIKE].
- **The spike worked end to end on this repo**, using Next 16.1.7 with Turbopack, Playwright 1.65.2 and MCR 3.3.1. Every `app/**` file showed up under its original TS path, including client components, the server component share page, metadata routes and the edge `og/route.tsx`. A threshold hook made the run exit non-zero [SPIKE].
- **Three non-obvious fixes were needed:**
  1. Playwright must stop the server with SIGTERM, not its default SIGKILL [S6]. Otherwise the server's coverage is never written [S5].
  2. Next's static-generation workers are stopped with SIGINT [S8] and write nothing. A small `--require` preload that calls `v8.takeCoverage()` on SIGINT/SIGTERM fixes this [S5][SPIKE].
  3. Filter MCR's output to `app/**`. Next's internal wrapper chunks otherwise show up as extra rows [SPIKE].
- **Treat "100% branches" as "100% of branches V8 can see in the emitted production code".** The compiler removes source branches such as `typeof window !== "undefined"` from each bundle before V8 sees them. Those branches are counted neither as covered nor as uncovered [SPIKE][S21]. A 100% target is reachable, but it needs tests for error paths plus a small, reviewed exclusion list (section 7).

---

## 1. Repo facts that matter

- **Stack:** Next `16.1.7`, React `19.2.3`, `next build` with no `--webpack` flag, so Turbopack is used. Turbopack is the default bundler in Next 16 [S13].
- **`next.config.ts`** is wrapped in `withSentryConfig`. Sentry options include a `webpack: {...}` block, but Turbopack ignores `webpack()` configuration [S12].
- **Route types:**
  - `app/s/[data]/page.tsx` is a dynamic server component.
  - `app/s/[data]/og/route.tsx` uses `export const runtime = "edge"` and `next/og` `ImageResponse`.
  - `/`, `/robots.txt`, `/sitemap.xml`, `/icon.svg` and `/sentry-example-page` are prerendered at build time (`○ (Static)` in the build output) [SPIKE].
- **Client components:** `app/components/*`, `app/s/[data]/CopyButton.tsx`, `app/global-error.tsx` and `app/sentry-example-page/page.tsx`.
- **`instrumentation.ts`** branches on `process.env.NEXT_RUNTIME` (`nodejs` / `edge`).
- **ADR 0001** (on `wayfinder/charting`): a change that adds a coverage exclusion or lowers a threshold weakens a Gate. That makes it an **Ask** and never an autonomous merge. The exclusion list must therefore be a reviewable artifact.
- **Local Node is v20.20.2.** MCR 3.x requires Node `>=22.18.0` [S15d][S16]. This decides the version question in section 5.

---

## 2. Browser coverage: Playwright `page.coverage`

- **Chromium only:** "Coverage APIs are only supported on Chromium-based browsers" [S1].
- **Format:** `stopJSCoverage()` returns V8's raw format (`url`, `scriptId`, `source`, `functions`). The docs show converting it with `v8-to-istanbul` [S1].
- **`resetOnNavigation`** defaults to `true`. Setting it to `false` keeps coverage across navigations, but the docs do not guarantee this [S1]. Start coverage per test and stop it when the test ends.
- **Block-level counts:** Playwright 1.65.2 starts coverage with `Profiler.startPreciseCoverage({ callCount: true, detailed: true })` [S2]. "Detailed" means block (branch) granularity. V8 inserts block counters at branch points and reports ranges down to individual expressions [S3].
- **Source maps:** browser bundles reference `.js.map` files through `sourceMappingURL`. With `productionBrowserSourceMaps`, Next writes the maps next to the JS and serves them [S10]. MCR used them to map coverage back to `app/components/*.tsx` [SPIKE].

## 3. Server coverage: `NODE_V8_COVERAGE` on `next start` (and `next build`)

- **What it does:** with `NODE_V8_COVERAGE=dir` set, Node writes V8 coverage and source-map data as JSON files into `dir`. The variable propagates to `child_process.spawn()` children [S4].
- **When it writes:** `v8.takeCoverage()` writes on demand and resets the counters. "When the process is about to exit, one last coverage will still be written to disk" [S5]. A process killed by an unhandled signal never reaches that point. The spike confirmed this: build workers stopped with SIGINT produced no app entries [SPIKE].
- **Stopping `next start` cleanly:** `next start` installs SIGINT/SIGTERM handlers. They close the HTTP server, close the Next server, then call `process.exit(0)` [S7]. Playwright's `webServer` sends **SIGKILL** to the process group unless `gracefulShutdown` is set. `{ signal: 'SIGTERM', timeout }` sends SIGTERM first [S6]. With that setting the server wrote its coverage file on every run [SPIKE].
- **Process layout:** in Next 16.1.7, `next start` serves from a single Node process. The spike wrote two coverage files: one for the `npx` wrapper and one for `next/dist/bin/next`. All app chunks were in the second one [SPIKE].
- **CDP alternative:** the old reference example (`cenfun/nextjs-with-playwright`) instead uses `NODE_OPTIONS=--inspect` and MCR's `CDPClient.writeCoverage()` in a global teardown. That example targets **Next 14 with `next dev` and webpack**, and forces `devtool: 'source-map'` [S17]. Its issue tracker shows the dev-mode approach broke on Next 15. Webpack dev reverted to `eval-source-map`, which MCR cannot parse. Turbopack worked for client code, but server components needed extra filtering [S18]. Against a production build, plain `NODE_V8_COVERAGE` plus SIGTERM is simpler and needs no inspector port.

### 3a. The edge-runtime OG route

- **How `next start` runs edge code:** it evaluates edge bundles with `vm.runInContext(content, context, { filename: filepath })` [S9]. That is the same V8 isolate as the server process, and the scripts carry `file://` URLs.
- **Result:** `NODE_V8_COVERAGE` captures `.next/server/edge/chunks/*.js`. MCR mapped it to `app/s/[data]/og/route.tsx`, with uncovered lines and branches reported [SPIKE].
- **Caveats:**
  - This holds only for the local `next start` sandbox. On a real edge host the code would run elsewhere, but the Gate runs locally, so this does not matter here.
  - Next marks the edge runtime as deprecated in its Turbopack rule conditions (`edge-light`) [S14]. Next 16 keeps edge `middleware.ts` only as a deprecated option [S13]. Moving the OG route to the Node runtime would remove the special case, but it already works as is.
  - `ImageResponse` renders through Satori and resvg (`next/dist/compiled/@vercel/og`, including `.wasm` chunks) [SPIKE]. Those are `node_modules` code and the source filter drops them. Only `route.tsx` itself counts.

### 3b. Build-time (prerendered) server code

- **The problem:** `/` (`app/page.tsx`), `robots.ts` and `sitemap.ts` are static. Their server code runs **only during `next build`**. With runtime-only coverage they showed 0% (`page.tsx` 0%, `robots.ts` 14% lines) even though their output is served [SPIKE].
- **Why the obvious fix fails:** `NODE_V8_COVERAGE` on `next build` alone produced **no** `.next/server` entries [SPIKE]. Next's worker wrapper stops jest-worker children with `child.kill('SIGINT')` [S8], so the workers never reach a normal exit.
- **Fix (verified):** preload a handler that flushes coverage on that signal. With `NODE_OPTIONS="--require ./e2e/flush-coverage.cjs"`, three build workers wrote coverage. `page.tsx`, `robots.ts` and `sitemap.ts` went to 100% after merging [SPIKE].

  ```js
  // e2e/flush-coverage.cjs: only active when NODE_V8_COVERAGE is set
  if (process.env.NODE_V8_COVERAGE) {
    for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { require("v8").takeCoverage(); process.exit(0); });
  }
  ```

- **Alternative:** force these routes dynamic in coverage mode. That would make the measured build differ from the deployed one, so it is not recommended.

## 4. Mapping back to TypeScript: source maps in a Turbopack production build

- **Client maps:** `productionBrowserSourceMaps: true` turns on browser maps for production builds [S10]. In Turbopack, the build default of `experimental.turbopackSourceMaps` is `productionBrowserSourceMaps` [S12].
- **Server maps:** `experimental.serverSourceMaps` "Enables source maps generation for the server production bundle" [S11].
- **Spike result:** with both flags set from an env var, the build wrote 76 server maps (including edge chunks) and 14 client maps. MCR resolved all of them [SPIKE].
- **Minified chunks are fine:** Turbopack minifies production builds by default (`turbopackMinify`, build default `true`) [S12]. MCR recommends V8's native ranges for minified output, and says mapping needs a precise enough sourcemap [S15f]. In the spike, uncovered lines reported for `og/route.tsx` and `url-parser.ts` matched the real untested branches.
- **Source paths need normalizing.** Turbopack map sources look like `[project]/app/...`. A git worktree also adds a path prefix, because Turbopack chose the parent repo's `yarn.lock` as root [SPIKE][S14]. MCR's `sourcePath` hook strips these. Setting `turbopack.root` explicitly avoids the ambiguity [S14].
- **SSR copies of client components merge into the same file.** A client component's SSR copy and its browser copy both map to the same `.tsx` path, and MCR merges them. One `UrlEditor.tsx` row appeared [SPIKE]. So a branch that only ran during SSR counts as covered.
  - An earlier report on Next 15 dev mode saw the SSR copy distort client branch numbers and filtered it out [S18]. The spike against a production build did not see this, but it is worth re-checking if numbers look wrong.
- **Sentry can delete the maps.** `withSentryConfig` deletes generated source maps after uploading them to Sentry by default (`deleteSourcemapsAfterUpload` defaults to `true`) [S20]. The coverage build must run without `SENTRY_AUTH_TOKEN`, or with deletion turned off. Otherwise the maps disappear before the report runs.

## 5. Build-time instrumentation (Istanbul) vs native V8

- **Babel works with Turbopack, so `babel-plugin-istanbul` is technically possible.** Since Next 16, Turbopack runs Babel automatically when it finds a Babel config. Unlike webpack, it still uses SWC for Next's internal transforms. Files in `node_modules` are excluded [S12][S13]. In Next 16, `next build --webpack` remains the opt-out [S13].
  - It was not spiked here, because the V8 path already worked.
  - It would add Babel to every build. The React Compiler note shows Next itself warns that Babel slows builds [S13].
  - Server and edge counters would land in separate `__coverage__` globals (per process and per `vm` context), and each would have to be extracted.
- **`swc-plugin-coverage-instrument`:** Istanbul-compatible instrumentation as an SWC wasm plugin. It warns that "SWC's plugin interface itself is under experimental stage", and that it may break without a major version bump [S19]. It also says it cannot behave exactly like Istanbul [S19]. Its README says nothing about Next or Turbopack [S19]. Not recommended for a Gate that agents depend on.
- **MCR's own guidance:** prefer V8 on Node and Chromium. Keep Istanbul only for Firefox/WebKit or downstream tools that need it. Istanbul instrumentation adds counters and code size [S15f].
- **Conclusion:** native V8 measures the real production build. Instrumentation measures a different, instrumented build.
- **Version choice:** MCR 3.x needs Node `>=22.18` [S15d][S16]. Either move local and test Node to 22 LTS, which Next 16 supports (minimum 20.9) [S13], or pin `monocart-coverage-reports@2`. The spike ran the test tooling on Node 22.23.5.

## 6. Spike (what was run and what happened)

**Versions:** Next 16.1.7 (Turbopack), `@playwright/test` 1.65.2 (Chromium 159), `monocart-coverage-reports` 3.3.1, and Node 22.23.5 for the tooling. Everything was installed in the worktree and nothing was committed.

**Pipeline** (wrapped in one shell script):

1. **Build:**

   ```sh
   E2E_COVERAGE=1 NODE_V8_COVERAGE=$PWD/.v8-build NODE_OPTIONS="--require $PWD/e2e/flush-coverage.cjs" next build
   ```

   `next.config.ts` read `E2E_COVERAGE` to set `productionBrowserSourceMaps` and `experimental.serverSourceMaps`.
2. **Tests:** `playwright test`, where `webServer` runs `NODE_V8_COVERAGE=.v8-server next start -p 3100` with `gracefulShutdown: { signal: "SIGTERM", timeout: 10000 }`.
   - An auto fixture wraps each test in `page.coverage.startJSCoverage({ resetOnNavigation: false })` / `stopJSCoverage()`, then `new CoverageReport(opts).add(cov)`.
   - MCR's shared `outputDir/.cache` merges data across workers [S15b].
   - A `globalSetup` calls `cleanCache()` [S15b].
3. **Report:** after Playwright exits, `mcr.addFromDir('.v8-server')`, `mcr.addFromDir('.v8-build')` [S15a], then `mcr.generate()`. An `onEnd` hook throws if `lines`, `branches` or `functions` is below 100. MCR's docs recommend throwing from the hook so the process exits non-zero [S15c].

**Results with three smoke tests** (home + Parse, share page, OG image):

- **Edge route:** `app/s/[data]/og/route.tsx` reported 54% lines and 19% branches, with specific uncovered line ranges. Edge coverage works.
- **Merged client and server data:** `app/lib/url-parser.ts` reached 100% lines, using both browser and server data.
- **Build-time coverage:** `page.tsx`, `robots.ts` and `sitemap.ts` were 0% / 14% / 20% lines without it, and 100% with it.
- **The gate failed as it should:** `Error: coverage below 100%: lines=57.94 branches=30.03 functions=31.84`, exit code 1.
- **Ignore comments work:** wrapping the `catch` in `app/lib/encoding.ts` with `/* v8 ignore start */ … /* v8 ignore stop */` took the file from 87.5% to 100% lines. The comment is not in the minified bundle but is in the map's `sourcesContent`, so MCR applies it to original source. MCR documents `v8 ignore start/stop/next [N]` [S15e], the same syntax as v8-to-istanbul [S18b].
- **Filtering:** without `outputFilter`, wrapper chunks like `.next/server/chunks/ssr/…next-internal…` and `edge/chunks/…og_route_actions…` appeared as rows and dragged the totals down. `entryFilter` + `sourceFilter` alone did not remove them. MCR's filtering docs don't say how unmapped entries are handled [S15g]. Adding `outputFilter: f => /^(app\/.*|instrumentation(-client)?)\.tsx?$/.test(f.sourcePath)` fixed it.
- **Noise:** the OG test uses `request` without a `page`, so the fixture added an empty array and MCR logged `The added coverage data must be Array(V8)…`. It was harmless. Skip `add()` when the array is empty.

## 7. Is 100% branch coverage realistic? What usually has to be excluded

**Ways V8 branch numbers differ from what you see in the source:**

- **Compile-time removed branches don't exist.** In the built server bundle, `decodeUrl` contains only the `Buffer.from(...)` branch. The `typeof window !== "undefined"` test and the `atob` arm are gone, and the client bundle has the reverse [SPIKE].
  - Next's SWC config replaces `typeof window` per target (`typeofs: { window: globalWindow ? 'object' : 'undefined' }`) [S21]. Turbopack's `import.meta.env` docs describe the same static branch removal [S12].
  - These branches never count against you, but they are not verified either. The e2e tests have to cover each side in its real environment.
  - MCR showed no branch figure at all for `encoding.ts` [SPIKE].
- **Minifier rewrites** (`if` to `&&`/`?:`, constant folding) change which ranges V8 sees. A sourcemap has to be precise enough to map them back [S15f]. Expect occasional odd single-line misses. Check them against the HTML report before adding an exclusion.
- **Best-effort vs precise.** V8's best-effort mode can lose data for functions that get garbage collected [S3]. Chromium coverage via Playwright uses precise mode [S2]. Node's `NODE_V8_COVERAGE` collects for the whole process lifetime [S4][S5].

**Repo code that will need a decision** (every item below goes on the reviewed list or gets a test):

| File / code | Why it's hard | Suggested handling |
|---|---|---|
| `app/sentry-example-page/page.tsx`, `app/api/sentry-example-api/route.ts` | Sentry wizard demo code that throws on purpose | Delete them rather than exclude them. This is a product decision, so it is an Ask/Idea. |
| `app/global-error.tsx` | Renders only when the root layout throws | Exclude, or add a test-only route that throws (adds surface area) |
| `instrumentation.ts`, `instrumentation-client.ts`, `sentry.*.config.ts` | Startup wiring with `NEXT_RUNTIME` branches | Both runtimes run inside `next start`, so it hit 100% [SPIKE]. Keep it in. |
| `catch` blocks for bad input (`encoding.ts`, `page.tsx` JSON parse fallback) | Reachable with malformed share links | Test them with malformed URLs. Don't exclude. |
| Dexie/IndexedDB failure paths in `app/lib/db.ts` / `transfer.ts` | Quota errors and blocked upgrades are hard to trigger | Some can be forced with `page.route` / storage tweaks. Exclude the rest with `v8 ignore` plus a list entry. |
| `app/lib/types.ts` | Type-only, no runtime code | Not counted when there is no executable code. Confirm it doesn't show as 0%. |

**Untested files:** MCR excludes them by default. `all: { dir, filter }` adds them as 0% [S15h]. For TSX, MCR needs a transformer to parse them (its example uses `@swc/core`) [S15h]. In the spike every `app/**` file was loaded at least once, so this did not come up. Keep `all` on so a newly added, never-loaded file fails the Gate.

**Exclusion list design** (recommendation, not from a source): put all exclusions in one file, e.g. `e2e/coverage-exclusions.json`, listing each path or `v8 ignore` site with a reason.

- The report script fails if the `v8 ignore` comments found under `app/` differ from that list. Then a quiet ignore comment counts as a Gate-weakening change under ADR 0001.
- Per-file thresholds are stricter than a global 100%. A global 100% is equivalent anyway, but per-file failures are easier for agents to act on.

## 8. Recommended setup

1. **Dependencies:** `@playwright/test` and `monocart-coverage-reports` as devDependencies. Use Node 22 LTS for the toolchain, or MCR 2.x on Node 20 (section 5).
2. **`next.config.ts`** (coverage-only flags):

   ```ts
   const coverage = process.env.E2E_COVERAGE === "1";
   const nextConfig: NextConfig = {
     productionBrowserSourceMaps: coverage,
     experimental: coverage ? { serverSourceMaps: true } : {},
     turbopack: { root: __dirname }, // stable source paths, esp. in worktrees
   };
   ```

3. **`e2e/flush-coverage.cjs`** preload (section 3b), used only for the coverage build.
4. **`playwright.config.ts`:**
   - `webServer.command: "NODE_V8_COVERAGE=.v8/server next start -p 3100"`
   - `gracefulShutdown: { signal: "SIGTERM", timeout: 10000 }`
   - `reuseExistingServer: false`, so a stale server without coverage is never reused.
   - Chromium project only for the coverage run.
   - `globalSetup` calls `mcr.cleanCache()`.
5. **Auto fixture:** start and stop `page.coverage` per test, and `mcr.add(list)` when the list is not empty.
6. **`e2e/coverage-report.mjs`** (runs after Playwright exits):
   - `addFromDir('.v8/server')` and `addFromDir('.v8/build')`, then `generate()`.
   - `entryFilter`: `/_next/static/chunks/` or `/.next/server/`.
   - `sourcePath`: strip `[project]/`.
   - `sourceFilter` and `outputFilter`: `app/**/*.ts(x)` and `instrumentation*`.
   - `all: ./app`.
   - Reports: `console-details`, `v8` (HTML), `json-summary`.
   - `onEnd` throws below 100% for lines, branches and functions, and also throws when there are no results [S15c].
   - It also checks the exclusion list against the `v8 ignore` comments it finds.
7. **One Gate command:**

   ```sh
   rm -rf .v8 coverage .next && E2E_COVERAGE=1 NODE_V8_COVERAGE=$PWD/.v8/build NODE_OPTIONS="--require $PWD/e2e/flush-coverage.cjs" next build && playwright test && node e2e/coverage-report.mjs
   ```

   Run it without `SENTRY_AUTH_TOKEN`.

## 9. Pitfalls (checklist)

- **Leaving out `gracefulShutdown`** means Playwright SIGKILLs the server and server coverage is silently missing [S6][S5]. Guard against it: have the report script fail if `.v8/server` has no file containing `.next/server/app`.
- **Prerendered routes** need build-time coverage plus the SIGINT flush preload. Without them, static pages read 0% [S8][SPIKE].
- **`reuseExistingServer: true`** can attach to a server started without `NODE_V8_COVERAGE`.
- **Stale `.next`, `.v8` or `coverage` folders** from an earlier build mix in coverage that no longer matches. MCR's own guidance is to use a fresh output dir and confirm a new, non-empty report was produced [S15c]. Always clean first.
- **Sentry** deletes source maps after upload by default [S20]. Never run the coverage build with an auth token.
- **The coverage build is not byte-identical to the deployed build.** The map flags add `.map` files and their `sourceMappingURL` comments. The executable code is otherwise the same production Turbopack output with the same minification [S12]. Don't deploy the coverage build unless shipping maps publicly is intended [S10].
- **Compile-time removed branches** (`typeof window`, `process.env.NODE_ENV`, `import.meta.env.*`) are invisible to the Gate [S21][S12][SPIKE].
- **Without `outputFilter`, Next's internal chunks show up as rows** and break the 100% check [SPIKE].
- **Chromium only** [S1]. Firefox/WebKit e2e runs can't add browser coverage.
- **MCR 3 requires Node ≥22.18** [S15d]. The repo currently runs Node 20.
- **Workers:** Playwright workers share MCR's `.cache` dir, which works in parallel [S15b]. Use an absolute `outputDir`, because the working directory differs between `webServer.cwd` and the test runner [S15b].
- **Ignore comments must be paired** (`start` … `stop`), which is the documented form [S15e]. In the spike, a `start` with no `stop` had no effect: the `catch` stayed uncovered [SPIKE]. Have the exclusion-list check reject unpaired markers.

## 10. Open questions

- Whether `babel-plugin-istanbul` through Turbopack's automatic Babel support gives better branch fidelity for `typeof window` style code. Not spiked; section 5 covers the trade-offs.
- Whether MCR's `all` option parses `.tsx` without a transformer when a file is never loaded. It didn't come up, since every file loaded.
- A long-running `next start` with many tests writes one large coverage file (the spike's was 38 MB for three tests). Size and merge time at full-suite scale were not measured.

---

## Sources

- [S1] Playwright, *class: Coverage*. https://playwright.dev/docs/api/class-coverage
- [S2] `playwright-core@1.65.2`, `lib/coreBundle.js` line 36911: `Profiler.startPreciseCoverage({ callCount: true, detailed: true })` (installed package).
- [S3] V8 blog, *JavaScript code coverage*. https://v8.dev/blog/javascript-code-coverage
- [S4] Node.js v22 docs, CLI, `NODE_V8_COVERAGE=dir`. https://nodejs.org/docs/latest-v22.x/api/cli.html#node_v8_coveragedir
- [S5] Node.js v22 docs, `v8.takeCoverage()` / `v8.stopCoverage()`. https://nodejs.org/docs/latest-v22.x/api/v8.html#v8takecoverage
- [S6] Playwright, *Web server*, `gracefulShutdown`. https://playwright.dev/docs/test-webserver
- [S7] `next@16.1.7`, `dist/server/lib/start-server.js` lines 326-380 (SIGINT/SIGTERM handler: `server.close`, `nextServer.close()`, `process.exit(0)`).
- [S8] `next@16.1.7`, `dist/lib/worker.js` lines 26-32 (`cleanupWorkers` sends `child.kill('SIGINT')`) and `end()` at lines 199-211.
- [S9] `next@16.1.7`, `dist/server/web/sandbox/context.js` lines 440-445 (`vm.runInContext(content, context, { filename: filepath })` for edge code).
- [S10] Next.js docs, `productionBrowserSourceMaps`. https://nextjs.org/docs/app/api-reference/config/next-config-js/productionBrowserSourceMaps
- [S11] `next@16.1.7`, `dist/server/config-shared.d.ts` lines 556-559 (`serverSourceMaps`: "Enables source maps generation for the server production bundle").
- [S12] Next.js docs, *Turbopack* (Babel support, `turbopackSourceMaps` / `turbopackMinify` defaults, `webpack()` not recognized, `import.meta.env` static branch removal), last updated 2026-11-25. https://nextjs.org/docs/app/api-reference/turbopack
- [S13] Next.js blog, *Next.js 16* (Turbopack default, `--webpack` opt-out, Babel in Turbopack, React Compiler relies on Babel, Node 20.9+, edge `middleware.ts` deprecated). https://nextjs.org/blog/next-16
- [S14] Next.js docs, `turbopack` config (root detection via lockfiles, `turbopack.root`, `babel-loader` auto-configured, `edge-light` condition "(deprecated)"). https://nextjs.org/docs/app/api-reference/config/next-config-js/turbopack
- [S15] monocart-coverage-reports docs:
  - [S15a] V8 collection. https://cenfun.github.io/monocart-coverage-reports/pages/v8.html
  - [S15b] Multiple processes. https://cenfun.github.io/monocart-coverage-reports/pages/multiprocessing.html
  - [S15c] Hooks (`onEnd`, throw on failure). https://cenfun.github.io/monocart-coverage-reports/pages/hooks.html
  - [S15d] Home page ("requires Node.js 22.18.0 or later"). https://cenfun.github.io/monocart-coverage-reports/
  - [S15e] Ignoring code. https://cenfun.github.io/monocart-coverage-reports/pages/ignoring-code.html
  - [S15f] V8 vs Istanbul. https://cenfun.github.io/monocart-coverage-reports/pages/compare-reports.html
  - [S15g] Filtering. https://cenfun.github.io/monocart-coverage-reports/pages/filtering.html
  - [S15h] Untested files. https://cenfun.github.io/monocart-coverage-reports/pages/untested-files.html
- [S16] npm registry, `monocart-coverage-reports@3.3.1` `engines.node: ">=22.18.0"` (`npm view monocart-coverage-reports engines`).
- [S17] cenfun/nextjs-with-playwright @ `0f3ba19` (Next 14, `next dev`, `NODE_V8_COVERAGE` + `--inspect`, `CDPClient` teardown). https://github.com/cenfun/nextjs-with-playwright
- [S18] monocart-reporter issue #161, *can not resolve source-map on Next.js 15* (eval-source-map, Turbopack, `[app-ssr]` filtering). https://github.com/cenfun/monocart-reporter/issues/161
  - [S18b] istanbuljs/v8-to-istanbul README (ignore hints). https://github.com/istanbuljs/v8-to-istanbul
- [S19] kwonoj/swc-plugin-coverage-instrument README. https://github.com/kwonoj/swc-plugin-coverage-instrument
- [S20] `@sentry/nextjs` (installed), `build/types/config/types.d.ts` lines 240-245 (`deleteSourcemapsAfterUpload`, "Defaults to `true`").
- [S21] `next@16.1.7`, `dist/build/swc/options.js` lines 118-120 (`typeofs: { window: globalWindow ? 'object' : 'undefined' }`). Observed in the Turbopack output in the spike.
- [S22] Repo: `GLOSSARY.md` and `docs/adr/0001-agents-merge-and-deploy-without-human-review.md` at commit `0e532ac` (branch `wayfinder/charting`).
- [SPIKE] Local spike in this worktree on 2026-12-05, described in section 6. Spike code not committed.
