#!/usr/bin/env bash
# Spike pipeline: instrumented-free production build -> e2e -> merged report + 100% gate
set -euo pipefail
ROOT=/home/steflix/url-explainer/.claude/worktrees/agent-a98ca16488b22e3ce
cd "$ROOT"
export PATH=/tmp/claude-1000/s/767059922687/scratchpad/node22/node_modules/node/bin:$PATH
rm -rf .v8-build .v8-server .next coverage
# 1. build with sourcemaps; capture build-time (prerender) server coverage
E2E_COVERAGE=1 NODE_V8_COVERAGE="$ROOT/.v8-build" NODE_OPTIONS="--require $ROOT/e2e-spike/flush-coverage.cjs" \
  npx next build > /tmp/claude-1000/s/767059922687/scratchpad/build.log 2>&1
echo "build ok"
# 2. e2e: browser coverage via page.coverage, server via NODE_V8_COVERAGE (flushed on SIGTERM)
npx playwright test -c e2e-spike/playwright.config.ts --reporter=dot 2>&1 | grep -v WebServer | tail -3
# 3. merge + gate
node e2e-spike/report.mjs .v8-server .v8-build
