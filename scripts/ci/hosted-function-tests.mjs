#!/usr/bin/env node
/**
 * Which tests can the hosted E2E lane not run yet? (#221)
 *
 * The hosted lane builds this commit's pages but talks to the shared hosted
 * project, whose Edge Functions are only the ones somebody has published. A test
 * that needs an unpublished function cannot pass there on any branch, and
 * publishing is a release step, not something CI does.
 *
 * So the lane asks. A function that answers 404 NOT_FOUND has its tagged tests
 * left out, with a warning on the run; they still run on every pull request in
 * e2e-local.yml, which serves this commit's functions. Once the function is
 * published the probe stops finding it missing and the tests run here again with
 * no edit.
 *
 * ONLY that exact answer excludes anything. A timeout, a 500 or a changed error
 * shape leaves the tests in, so they fail where somebody will look.
 *
 * Writes `invert=<pattern>` to $GITHUB_OUTPUT (empty when nothing is missing).
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Functions some test needs. The tag on such a test is `@needs-fn-<name>`. */
export const FUNCTIONS = ['delete-account', 'retry-subscription'];

export const tagFor = (name) => `@needs-fn-${name}`;

/** True only for the gateway's own "no such function" answer. */
export function isUnpublished(status, body) {
  if (status !== 404) return false;
  try {
    return JSON.parse(body).code === 'NOT_FOUND';
  } catch {
    return false;
  }
}

export function invertPattern(missing) {
  return missing.map(tagFor).join('|');
}

export async function findUnpublished(baseUrl, fetchImpl = fetch) {
  const missing = [];
  for (const name of FUNCTIONS) {
    try {
      // A CORS preflight: no credentials, and the function does no work.
      const res = await fetchImpl(`${baseUrl}/functions/v1/${name}`, {
        method: 'OPTIONS',
        signal: AbortSignal.timeout(20000),
      });
      if (isUnpublished(res.status, await res.text())) missing.push(name);
    } catch (error) {
      console.log(`Could not ask about ${name}, so its tests run: ${error}`);
    }
  }
  return missing;
}

async function main() {
  const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const missing = baseUrl ? await findUnpublished(baseUrl) : [];
  for (const name of missing) {
    console.log(
      `::warning title=Not tested on the hosted project::${name} is not published there, ` +
        `so tests tagged ${tagFor(name)} are left out of this run. They run in E2E (local).`
    );
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `invert=${invertPattern(missing)}\n`
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
