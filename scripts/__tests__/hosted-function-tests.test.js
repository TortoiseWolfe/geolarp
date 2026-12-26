/**
 * The hosted lane leaves out tests whose Edge Function is not published (#221).
 * A filter is a place where coverage can vanish quietly, so what it may exclude,
 * and where those tests must still run, is pinned here.
 */

'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const load = () => import('../ci/hosted-function-tests.mjs');

/** Every `@needs-fn-*` tag written in an E2E spec. */
function tagsInSpecs(dir = path.join(ROOT, 'tests', 'e2e'), found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) tagsInSpecs(full, found);
    else if (entry.name.endsWith('.spec.ts')) {
      found.push(
        ...(fs.readFileSync(full, 'utf8').match(/@needs-fn-[a-z-]+/g) || [])
      );
    }
  }
  return found;
}

const answer = (status, body) => async () => ({
  status,
  text: async () => body,
});

describe('hosted lane: tests that need an unpublished function', () => {
  it('excludes only on the gateway saying the function does not exist', async () => {
    const { isUnpublished } = await load();
    assert.strictEqual(isUnpublished(404, '{"code":"NOT_FOUND"}'), true);
    for (const [status, body] of [
      [200, 'ok'],
      [401, '{"code":"NOT_FOUND"}'],
      [404, 'page not found'],
      [404, '{"error":"Subscription not found"}'],
      [500, '{"code":"BOOT_ERROR"}'],
    ]) {
      assert.strictEqual(
        isUnpublished(status, body),
        false,
        `${status} ${body}`
      );
    }
  });

  it('runs everything when the functions answer, or cannot be asked', async () => {
    const { findUnpublished } = await load();
    assert.deepStrictEqual(
      await findUnpublished('http://x', answer(200, 'ok')),
      []
    );
    assert.deepStrictEqual(
      await findUnpublished('http://x', async () => {
        throw new Error('network down');
      }),
      []
    );
  });

  it('names each missing function in the pattern', async () => {
    const { findUnpublished, invertPattern, FUNCTIONS } = await load();
    const missing = await findUnpublished(
      'http://x',
      answer(404, '{"code":"NOT_FOUND"}')
    );
    assert.deepStrictEqual(missing, FUNCTIONS);
    assert.strictEqual(
      invertPattern(missing),
      '@needs-fn-delete-account|@needs-fn-retry-subscription'
    );
  });

  it('every tag has a real function the probe asks about, and the reverse', async () => {
    const { FUNCTIONS, tagFor } = await load();
    const tags = tagsInSpecs();
    assert.deepStrictEqual(
      [...new Set(tags)].sort(),
      FUNCTIONS.map(tagFor).sort()
    );
    assert.strictEqual(tags.length, 3, 'a tagged test was added or removed');
    for (const name of FUNCTIONS) {
      assert.ok(
        fs.existsSync(
          path.join(ROOT, 'supabase', 'functions', name, 'index.ts')
        ),
        `${name} is not a function in this repo`
      );
    }
  });

  it('the local lane still runs them', () => {
    const local = read('.github', 'workflows', 'e2e-local.yml');
    assert.ok(/--grep-invert='@hosted'/.test(local));
    assert.ok(!local.includes('needs-fn'));
  });

  it('the hosted lane takes its only filter from the probe', () => {
    const hosted = read('.github', 'workflows', 'e2e.yml');
    assert.ok(hosted.includes('node scripts/ci/hosted-function-tests.mjs'));
    assert.deepStrictEqual(hosted.match(/--grep-invert[^ )\n]*/g), [
      '--grep-invert="$UNPUBLISHED"',
    ]);
  });
});
