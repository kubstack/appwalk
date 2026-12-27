import assert from 'node:assert/strict';
import test from 'node:test';
import { flowSimilarityKey } from '../../src/execution/report.js';
import { formatElapsed } from '../../src/logging/logger.js';

test('a duration is shown in the unit that fits it, and never as 60 seconds', () => {
  const cases: Array<[number, string]> = [
    [320, '320ms'],
    [4_200, '4.2s'],
    [59_940, '59.9s'],
    [59_960, '1m 00s'],
    [60_000, '1m 00s'],
    [65_000, '1m 05s'],
    [119_600, '2m 00s'],
    [119_400, '1m 59s'],
    [3_600_000, '60m 00s'],
  ];
  for (const [ms, expected] of cases) assert.equal(formatElapsed(ms), expected, `${ms} ms`);
});

test('flow titles in any language are compared by their letters', () => {
  assert.equal(flowSimilarityKey('Checkout flow 1'), flowSimilarityKey('checkout   flow 22'));
  assert.notEqual(flowSimilarityKey('Nákup zboží'), flowSimilarityKey('Přihlášení uživatele'));
  assert.notEqual(flowSimilarityKey('Корзина'), flowSimilarityKey('Оплата'));
  assert.equal(flowSimilarityKey('Nákup 1'), flowSimilarityKey('nákup 2'));
});
