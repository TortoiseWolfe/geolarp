#!/usr/bin/env bash
# Runs the tests that need a real browser (#196) in the Playwright image.
# Dependencies must already be installed in the checkout.
# Usage: test-browser-units.sh [vitest config]
set -euo pipefail

# `-e NAME` with no value copies it from this shell, so no key is on the command line.
# --network=host lets the live config reach a stack on the runner.
exec docker run --rm --init --network=host \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  -e CI \
  -e NEXT_PUBLIC_SUPABASE_URL \
  -e NEXT_PUBLIC_SUPABASE_ANON_KEY \
  -e SUPABASE_SERVICE_ROLE_KEY \
  -e TEST_USER_PRIMARY_EMAIL \
  -e TEST_USER_PRIMARY_PASSWORD \
  -v "$PWD":/work -w /work \
  "${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.55.0-noble}" \
  node_modules/.bin/vitest run --config "${1:-vitest.browser.config.ts}"
