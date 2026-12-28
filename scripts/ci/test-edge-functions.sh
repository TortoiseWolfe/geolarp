#!/usr/bin/env bash
# Type-checks and tests every Supabase Edge Function that has an index.test.ts
# (#196). Vitest excludes them because they are Deno code, and until this script
# nothing ran them. The provider keys are placeholders and the providers are
# stubbed. The webhook tests write rows, so they need the local Supabase stack
# (NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) and fail without it.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
IMAGE=denoland/deno:alpine-1.46.3

docker run --rm --init --network host \
  -e NEXT_PUBLIC_SUPABASE_URL -e SUPABASE_SERVICE_ROLE_KEY \
  -v "$ROOT/supabase:/w/supabase:ro" -w /w/supabase/functions "$IMAGE" sh -c '
  failed=0
  for test in */index.test.ts; do
    dir=$(dirname "$test")
    echo "== $dir"
    (
      cd "$dir" &&
      deno check --no-lock --config deno.json index.ts index.test.ts &&
      deno test --no-lock --config deno.json --allow-env --allow-net --allow-read --allow-run index.test.ts
    ) || failed=1
  done
  exit $failed
'
