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
#
# A full run (no arguments) also checks the e2e test count against
# e2e/test-count, and, when it started on a clean tree and passed, records
# HEAD as verified (in the git directory's autonomy-verified file, which the
# merge-guard reads).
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

full_run=false
if [[ $# -eq 0 ]]; then full_run=true; fi
start_head="$(git rev-parse HEAD)"
clean_at_start=false
if [[ -z "$(git status --porcelain)" ]]; then clean_at_start=true; fi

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

# A full run (no test filter) must include a passing test for every Required flow,
# and exactly as many tests as e2e/test-count says.
if [[ "$full_run" == true ]]; then
  test_count="$(npx playwright test --list | sed -n 's/^Total: \([0-9]*\) tests.*/\1/p')"
  expected_count="$(tr -d '[:space:]' < e2e/test-count)"
  if [[ "$test_count" != "$expected_count" ]]; then
    if [[ "$test_count" -gt "$expected_count" ]]; then
      echo "The e2e suite has $test_count tests; raise e2e/test-count from $expected_count to $test_count." >&2
    else
      echo "The e2e suite has $test_count tests, fewer than the $expected_count in e2e/test-count. Removing tests weakens a Gate." >&2
    fi
    exit 1
  fi
  export REQUIRED_FLOWS_GATE=1
fi
PW_TEST_CONNECT_WS_ENDPOINT="ws://127.0.0.1:${PW_PORT}/" npx playwright test "$@"

node e2e/coverage/report.mjs

step "machinery"
node --test --experimental-test-coverage --test-coverage-include='machinery/**' \
  --test-coverage-exclude='machinery/test/**' 'machinery/**/*.test.ts'

if [[ "$full_run" == true && "$clean_at_start" == true && -z "$(git status --porcelain)" \
      && "$(git rev-parse HEAD)" == "$start_head" ]]; then
  echo "$start_head" >> "$(git rev-parse --path-format=absolute --git-common-dir)/autonomy-verified"
  echo "Recorded $start_head as verified."
fi

printf '\n\033[1;32mAll Gates passed.\033[0m\n'
