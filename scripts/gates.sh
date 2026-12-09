#!/usr/bin/env bash
# The Gate runner: every change must pass these, in order, before it merges.
# Used by the owner and by the Autonomy system. Stops at the first failure.
#
#   1. lint        eslint, zero warnings
#   2. typecheck   next typegen + tsc --noEmit
#   3. build       next build (production)
#   4. e2e         a separate coverage build, Playwright against its `next start`
#                  (browser in the pinned image), then the coverage report
#                  (coverage/index.html; no threshold yet). A full run also
#                  needs a passing test for every Required flow.
#   5. machinery   the Autonomy machinery's test suite (node --test), against a
#                  fake HTTP server and a stub `claude`. Its coverage is
#                  reported, with no threshold.
set -euo pipefail

cd "$(dirname "$0")/.."

# The Playwright version is pinned in package.json; the browser image must match it.
PW_VERSION="$(node -p 'require("@playwright/test/package.json").version')"
PW_IMAGE="mcr.microsoft.com/playwright:v${PW_VERSION}-noble"
PW_PORT="${PW_PORT:-3301}"

step() { printf '\n\033[1m== Gate: %s ==\033[0m\n' "$1"; }

if [[ "$(node -p 'process.versions.node.split(".")[0]')" != "24" ]]; then
  echo "Node 24 is required (found $(node --version)). Run 'nvm use' first." >&2
  exit 1
fi

step "lint"
npx eslint --max-warnings 0

step "typecheck"
# Regenerate Next's route types first, so deleted routes can't leave stale ones.
npx next typegen >/dev/null
npx tsc --noEmit
npx tsc --noEmit -p machinery

step "build"
npx next build

step "e2e"
# The coverage build: source maps on, its own folder (.next-coverage), never
# deployed, and never given the Sentry token. NODE_V8_COVERAGE records the
# server code that runs only while pages are prerendered.
rm -rf .next-coverage .v8 coverage
mkdir -p .v8
export E2E_COVERAGE=1
env -u SENTRY_AUTH_TOKEN NODE_V8_COVERAGE="$PWD/.v8/build" \
  NODE_OPTIONS="--import \"$PWD/e2e/coverage/flush-coverage.mjs\"" \
  npx next build > .v8/next-build.log 2>&1 || { cat .v8/next-build.log >&2; exit 1; }

container="gates-browser-$$"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Host networking lets the remote browser reach `next start` on localhost.
docker run -d --rm --init --name "$container" --network host \
  --user pwuser --workdir /home/pwuser "$PW_IMAGE" \
  /bin/sh -c "npx -y playwright@${PW_VERSION} run-server --port ${PW_PORT} --host 127.0.0.1" >/dev/null

browser_up=false
for _ in $(seq 1 60); do
  if curl -s -o /dev/null "http://127.0.0.1:${PW_PORT}/"; then browser_up=true; break; fi
  sleep 1
done
if [[ "$browser_up" != true ]]; then
  echo "The Playwright browser container ($PW_IMAGE) did not start within 60s:" >&2
  docker logs "$container" 2>&1 | tail -20 >&2 || true
  exit 1
fi

# A full run (no test filter) must include a passing test for every Required flow.
if [[ $# -eq 0 ]]; then export REQUIRED_FLOWS_GATE=1; fi
PW_TEST_CONNECT_WS_ENDPOINT="ws://127.0.0.1:${PW_PORT}/" npx playwright test "$@"

node e2e/coverage/report.mjs

step "machinery"
npm run --silent machinery

printf '\n\033[1;32mAll Gates passed.\033[0m\n'
