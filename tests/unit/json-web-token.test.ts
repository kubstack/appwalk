import assert from 'node:assert/strict';
import test from 'node:test';
import { containsJsonWebToken, replaceJsonWebTokens } from '../../src/security/json-web-token.js';
import { Redactor, REDACTED_VALUE } from '../../src/security/redaction.js';

// The expression the scanner replaced. It is the definition of what a token is; it is only usable on short text,
// because it takes quadratic time on a long run of `eyJ-`.
const REFERENCE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gi;

const REAL_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

test('a token is found wherever it sits in the text, and only a whole one', () => {
  assert.equal(replaceJsonWebTokens(`Authorization: ${REAL_JWT} next`, '[X]'), 'Authorization: [X] next');
  assert.equal(replaceJsonWebTokens(`a=${REAL_JWT}&b=${REAL_JWT}`, '[X]'), 'a=[X]&b=[X]');
  assert.equal(
    replaceJsonWebTokens('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0', '[X]'),
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0',
  );
  assert.equal(containsJsonWebToken('just text, no token'), false);
  assert.equal(containsJsonWebToken(REAL_JWT), true);
});

test('the scanner agrees with the expression it replaced on every short text', () => {
  // A small deterministic generator, so a failure names a text that can be reproduced.
  let seed = 0x9e3779b9;
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let withToken = 0;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const segment = () =>
    pick(['', '', 'eyJ', 'eyJ', 'eyj', 'EYJ', 'eJ', 'ey']) +
    Array.from({ length: Math.floor(next() * 4) }, () => pick(['a', 'b', '1', '-', '_', 'e', 'J'])).join('');
  // Texts built the way a token is, with the parts that make a token fail: empty or missing segments, a word
  // character before the start, hyphens at the end, a space or a fourth segment where a dot belongs.
  for (let round = 0; round < 60_000; round += 1) {
    const segments = Array.from({ length: 1 + Math.floor(next() * 5) }, segment);
    let text = pick(['', '', ' ', '-', '_', 'a', '=', 'x ']);
    segments.forEach((part, index) => {
      text += (index === 0 ? '' : pick(['.', '.', '.', '.', '..', ' ', '-'])) + part;
    });
    text += pick(['', '', ' ', '-', '--', '=', ' Bearer x', '.']);
    if (new RegExp(REFERENCE.source, 'i').test(text)) withToken += 1;
    assert.equal(replaceJsonWebTokens(text, '#'), text.replace(REFERENCE, '#'), `different on ${JSON.stringify(text)}`);
    assert.equal(containsJsonWebToken(text), new RegExp(REFERENCE.source, 'i').test(text), JSON.stringify(text));
  }
  assert.ok(
    withToken > 5_000,
    `only ${withToken} of the generated texts held a token, so the comparison proves little`,
  );
});

test('a page cannot stall the redactor with a long run of token starts', () => {
  for (const text of [
    'eyJ-'.repeat(200_000),
    'eyJa.'.repeat(160_000),
    `${'a'.repeat(300_000)}.${'eyJ.'.repeat(80_000)}`,
  ]) {
    const started = Date.now();
    new Redactor().text(text);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1500, `${text.length} characters took ${elapsed} ms`);
  }
});

test('the redactor still blanks a token, a bearer value and a hyphenated token, and leaves other text alone', () => {
  const redactor = new Redactor();
  assert.equal(redactor.text(`jwt ${REAL_JWT} end`), `jwt ${REDACTED_VALUE} end`);
  assert.equal(redactor.text('sent Bearer abc.def.ghi'), `sent Bearer ${REDACTED_VALUE}`);
  assert.equal(redactor.text(`x-${REAL_JWT}`), `x-${REDACTED_VALUE}`);
  assert.equal(redactor.text('nothing secret here'), 'nothing secret here');
  assert.equal(redactor.hasSensitiveData(REAL_JWT), true);
  assert.equal(redactor.hasSensitiveData('Bearer abc'), true);
  assert.equal(redactor.hasSensitiveData('eyJ is only a prefix'), false);
});
