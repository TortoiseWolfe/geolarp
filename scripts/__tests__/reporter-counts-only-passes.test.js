/**
 * A failed E2E test must never read as a pass in the shard log (#219, PR #228).
 *
 * Three hosted shards on PR #228 ended `exit code 1` under a last line that said
 * "N passing test(s), all ran at least one assertion", and were written off as an
 * infrastructure flake. Tests had failed. Two things hid it:
 *
 *   1. assertion-count-reporter counted every test that reached an `expect`,
 *      failed ones included, and called the total "passing".
 *   2. the hosted shard passed `--reporter=blob,...` with no `list`, so no failure
 *      was ever named in the log of the job that failed.
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = path.join(
  ROOT,
  'tests',
  'e2e',
  'reporters',
  'assertion-count-reporter.ts'
);

/** Transpiled rather than imported: CI runs Node 20, which cannot load `.ts`. */
function loadReporter() {
  const { outputText } = ts.transpileModule(fs.readFileSync(SOURCE, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-build-'));
  const built = path.join(dir, 'reporter.cjs');
  fs.writeFileSync(built, outputText);
  try {
    return require(built).default;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Drive the reporter the way Playwright does, and return its verdict file. */
async function run(attempts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assertion-count-'));
  const file = path.join(dir, 'zero-assertions.json');
  const previous = process.env.ZERO_ASSERTION_OUTPUT;
  const log = console.log;
  process.env.ZERO_ASSERTION_OUTPUT = file;
  console.log = () => {};
  try {
    const Reporter = loadReporter();
    const reporter = new Reporter();
    for (const { title, status, expects } of attempts) {
      const spec = {
        title,
        location: { file: path.join(process.cwd(), 'a.spec.ts'), line: 1 },
      };
      for (let i = 0; i < expects; i++) {
        reporter.onStepEnd(spec, { status }, { category: 'expect' });
      }
      reporter.onTestEnd(spec, { status });
    }
    await reporter.onEnd();
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } finally {
    console.log = log;
    if (previous === undefined) delete process.env.ZERO_ASSERTION_OUTPUT;
    else process.env.ZERO_ASSERTION_OUTPUT = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('the assertion-count reporter counts only passing tests', () => {
  it('leaves failed, timed-out and skipped tests out of the passing count', async () => {
    const verdict = await run([
      { title: 'passes', status: 'passed', expects: 2 },
      { title: 'fails', status: 'failed', expects: 1 },
      { title: 'times out', status: 'timedOut', expects: 1 },
      { title: 'skips late', status: 'skipped', expects: 1 },
    ]);
    assert.equal(verdict.observed, 1);
    assert.deepEqual(verdict.silent, []);
  });

  it('counts a test that passed on retry once', async () => {
    const verdict = await run([
      { title: 'flaky', status: 'failed', expects: 1 },
      { title: 'flaky', status: 'passed', expects: 1 },
    ]);
    assert.equal(verdict.observed, 1);
  });

  it('still names a passing test that asserted nothing', async () => {
    const verdict = await run([
      { title: 'silent', status: 'passed', expects: 0 },
      { title: 'fails', status: 'failed', expects: 3 },
    ]);
    assert.equal(verdict.observed, 1);
    assert.deepEqual(verdict.silent, ['a.spec.ts:1 › silent']);
  });
});

describe('a hosted shard names its failures in its own log', () => {
  it('every `--reporter=` that writes a blob also writes a readable list', () => {
    const src = fs.readFileSync(
      path.join(ROOT, '.github', 'workflows', 'e2e.yml'),
      'utf8'
    );
    const blobLists = src
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .map((line) => line.match(/--reporter=(\S+)/)?.[1].split(','))
      .filter((names) => names?.includes('blob'));

    assert.ok(blobLists.length >= 1, 'no blob shard found in e2e.yml');
    for (const names of blobLists) assert.ok(names.includes('list'), names);
  });
});
