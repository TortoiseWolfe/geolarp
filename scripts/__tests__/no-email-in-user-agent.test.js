/**
 * A request to a third party must never carry a personal email address (#198).
 *
 * Three map/3D-model scripts sent `jonpohlner@gmail.com` in their User-Agent,
 * which every site they called could read and log. This guard reads every
 * tracked file and fails on an email address that appears on a line setting a
 * User-Agent, including the constant assignment one line above the fetch.
 *
 * The detector is checked against known good and known bad lines first, so a
 * green run means the scan could have failed rather than that it looked at
 * nothing.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const HEADER = /user-agent/i;
const CONSTANT = /\bUSER_?AGENT\b/;

/** Every line that both carries an email and sets/names a User-Agent. */
function findUserAgentLeaks(text) {
  return text
    .split('\n')
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => EMAIL.test(line))
    .filter(({ line }) => HEADER.test(line) || CONSTANT.test(line))
    .map(({ line, number }) => `${number}: ${line.slice(0, 160)}`);
}

const SCANNED = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.mdx',
  '.yml',
  '.yaml',
  '.sh',
  '.bash',
  '.py',
  '.sql',
  '.html',
  '.css',
]);

/** Env and key files are never read: this guard has no business opening them. */
function isExcluded(file) {
  const base = path.basename(file);
  return (
    base === '.env' ||
    base.startsWith('.env.') ||
    base.endsWith('.env') ||
    /\.(pem|key|p12|pfx)$/i.test(base)
  );
}

// Built from pieces so this file does not itself contain the literal it
// hunts for; a guard that matches its own fixtures fails on every run.
const ADDRESS = 'person' + '@' + 'example.com';

describe('no personal email in a User-Agent (#198)', () => {
  it('flags an email on a User-Agent header line', () => {
    const leaks = findUserAgentLeaks(
      `headers: { 'User-Agent': 'tools/1.0 (${ADDRESS})' }`
    );
    assert.strictEqual(leaks.length, 1, JSON.stringify(leaks));
  });

  it('flags an email in a USER_AGENT constant assignment', () => {
    const leaks = findUserAgentLeaks(
      `const USER_AGENT = 'tools/1.0 (${ADDRESS})';`
    );
    assert.strictEqual(leaks.length, 1, JSON.stringify(leaks));
  });

  it('allows a generic client name with a repo link', () => {
    const leaks = findUserAgentLeaks(
      [
        "const USER_AGENT = 'tools/1.0 (+https://github.com/TortoiseWolfe/geolarp)';",
        "fetch(url, { headers: { 'User-Agent': USER_AGENT } });",
      ].join('\n')
    );
    assert.deepStrictEqual(leaks, []);
  });

  it('does not flag an email that is not near a User-Agent', () => {
    const leaks = findUserAgentLeaks(
      `const CONTACT = '${ADDRESS}'; // support address, not a header`
    );
    assert.deepStrictEqual(leaks, []);
  });

  it('finds no personal email in any tracked User-Agent line', () => {
    // `-z` keeps paths with spaces intact; the list is exactly what git tracks.
    const tracked = execFileSync('git', ['ls-files', '-z'], {
      cwd: ROOT,
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
    })
      .toString('utf8')
      .split('\0')
      .filter(Boolean);

    const leaks = [];
    for (const file of tracked) {
      if (isExcluded(file)) continue;
      if (!SCANNED.has(path.extname(file).toLowerCase())) continue;
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      for (const hit of findUserAgentLeaks(text)) leaks.push(`${file}:${hit}`);
    }

    assert.deepStrictEqual(
      leaks,
      [],
      `A third-party request would send a personal email address (#198):\n${leaks.join('\n')}`
    );
  });
});
