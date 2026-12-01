/**
 * `Signup Mailer E2E` must stay REQUIRABLE — i.e. it must always report
 * (#870, pattern established for Conformance in #869).
 *
 * WHAT WENT WRONG. The workflow carried a trigger `paths:` filter, so it reported nothing
 * on an unrelated PR. A required check that never reports is **pending forever**, not
 * skipped, so it could not be required — the pattern #572 catalogued, in which only two
 * of thirteen workflows could actually block a merge.
 *
 * WHY THIS SUITE PARTICULARLY. It is the only coverage of a REAL form signup against a
 * real mailbox. #288 exists because every suite was green while no human could actually
 * sign up on production — this is the check that would have caught that, and it could not
 * block anything.
 *
 * WHAT THIS PINS. The three properties that together make the workflow requirable:
 *   1. no trigger `paths:` filter, so it always reports;
 *   2. an aggregate job that runs `if: always()`, so it reports even when the suite is
 *      skipped or cancelled;
 *   3. the aggregate does not treat a cancelled suite as a pass.
 *
 * WHAT IT CANNOT CHECK: that branch protection actually requires the context. That lives
 * in a GitHub setting, not this repo — `required-checks-documented.test.js` reconciles
 * the documented set against the live one.
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'signup-mailer.yml');

function workflow() {
  return fs.readFileSync(WORKFLOW, 'utf8');
}

/** The `on:` block only — a `paths:` deeper in the file is a job input, not a trigger. */
function triggerBlock(src) {
  const start = src.search(/^on:$/m);
  assert.ok(start !== -1, 'no `on:` block found in signup-mailer.yml');
  const rest = src.slice(start + 3);
  const end = rest.search(/^\S/m);
  return end === -1 ? rest : rest.slice(0, end);
}

describe('Signup Mailer can be a required check (#870)', () => {
  it('reads the workflow and finds a real trigger block', () => {
    // Non-vacuity. Every assertion below is over this text; if the parse breaks they all
    // pass against nothing, which is the shape this file exists to prevent.
    const on = triggerBlock(workflow());
    assert.match(on, /pull_request:/, 'trigger block has no pull_request');
    assert.match(on, /push:/, 'trigger block has no push');
  });

  it('has NO trigger paths filter', () => {
    const on = triggerBlock(workflow());
    assert.ok(
      !/^\s+paths:/m.test(on),
      'signup-mailer.yml has a trigger `paths:` filter again. That makes it report ' +
        'NOTHING on an unrelated PR, and a required check that never reports is ' +
        'PENDING FOREVER — so the check cannot be required, which is how Conformance ' +
        'stayed red across six merges (#572). The suite runs on every PR instead.'
    );
  });

  it('has an aggregate job that reports even when the suite is cancelled or never starts', () => {
    const src = workflow();
    assert.match(
      src,
      /^\s{2}result:/m,
      'no `result:` aggregate job — without one there is no context that always reports'
    );
    const result = src.slice(src.search(/^\s{2}result:/m));
    assert.match(
      result,
      /if:\s*always\(\)/,
      'the `result` job is not `if: always()`, so it is skipped when the suite is ' +
        'skipped — and a skipped required check is pending forever'
    );
    assert.match(
      result,
      /needs:\s*\[signup-mailer\]/,
      'the `result` job must depend on the suite and nothing else'
    );
  });

  it('does NOT treat a cancelled suite as a pass', () => {
    const src = workflow();
    const result = src.slice(src.search(/^\s{2}result:/m));
    // The whole family of defects here is a signal that reports success without
    // observing its subject. A cancelled run observed nothing.
    assert.ok(
      /success\)\s*echo[^\n]*exit 0/.test(result) &&
        /\*\)\s*echo[^\n]*exit 1/.test(result),
      'the `result` job must pass ONLY on success and fail on anything else. A ' +
        'cancelled run observed nothing, and calling that green is the #396 shape.'
    );
  });

  it('has no `changes` job: the suite runs on every pull request', () => {
    const src = workflow();
    assert.ok(
      !/^\s{2}changes:/m.test(src),
      'a `changes` job is back. A skipped suite shows as a skipped check next to a ' +
        'green aggregate that observed nothing (ScriptHammer #1541).'
    );
    assert.ok(
      !/needs\.changes/.test(src),
      'something still reads `needs.changes`, and no such job exists'
    );
  });

  it('has a `signup-mailer` suite job with no `if:` that can skip it', () => {
    const src = workflow();
    const start = src.search(/^\s{2}signup-mailer:/m);
    const end = src.search(/^\s{2}result:/m);
    assert.ok(start !== -1 && end > start, 'job layout unexpected');
    assert.ok(
      !/^\s{4}if:/m.test(src.slice(start, end)),
      'the suite job has a job-level `if:`: it can skip, and a skip observed nothing'
    );
  });
});
