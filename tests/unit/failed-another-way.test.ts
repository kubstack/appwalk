import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExpectationObservation, FailedCheckFindings } from '../../src/types.js';
import { failedAnotherWay } from '../../src/verify/failed-another-way.js';

const failed = (found: FailedCheckFindings, check: Partial<ExpectationObservation> = {}): ExpectationObservation => ({
  expectationIndex: 1,
  status: 'violated',
  assertion: 'containsText',
  locator: '#total',
  value: '120',
  detail: 'It failed.',
  found,
  ...check,
});
const counted = (matchedAtFirst: number, matched: number, expectedCount: number) =>
  failed({ matched, matchedAtFirst }, { assertion: 'count', locator: 'li', expectedCount });

test('a check that fails again counts as the same failure unless the replay proves another reason', () => {
  assert.equal(failedAnotherWay(failed({ matched: 1 }), failed({ matched: 1 })), undefined);
  assert.equal(failedAnotherWay(failed({}), failed({})), undefined, 'nothing is known about either');
  assert.equal(failedAnotherWay(failed({ matched: 1 }), undefined), undefined);
});

test('a page the server refused only in the replay does not show the problem', () => {
  assert.match(failedAnotherWay(failed({ matched: 1 }), failed({ matched: 0, pageStatus: 429 }))!, /HTTP 429/);
  assert.equal(failedAnotherWay(failed({ pageStatus: 404 }), failed({ pageStatus: 404 })), undefined);
});

test('an element that is missing only in the replay leaves open what it is like, but not whether it is shown', () => {
  assert.match(failedAnotherWay(failed({ matched: 1 }), failed({ matched: 0 }))!, /was not there at all/);
  assert.equal(failedAnotherWay(failed({ matched: 0 }), failed({ matched: 0 })), undefined);
  const invisible = { assertion: 'visible' } as const;
  assert.equal(failedAnotherWay(failed({ matched: 1 }, invisible), failed({ matched: 0 }, invisible)), undefined);
});

test('a wrong count is no repeated problem when the replay changed it by as many as expected', () => {
  assert.match(failedAnotherWay(counted(0, 2, 1), counted(2, 3, 1))!, /from 2 to 3[^]*from 0 to 2, and 1 was expected/);
  assert.equal(failedAnotherWay(counted(0, 2, 1), counted(2, 4, 1)), undefined, 'doubled again');
  assert.match(failedAnotherWay(counted(5, 5, 4), counted(6, 5, 4))!, /from 6 to 5/, 'deleted this time');
  assert.equal(failedAnotherWay(counted(5, 5, 4), counted(5, 5, 4)), undefined, 'still not deleted');
  assert.equal(failedAnotherWay(counted(1, 2, 1), counted(2, 2, 1)), undefined, 'no change was expected');
  assert.equal(
    failedAnotherWay(failed({ matched: 2 }, { assertion: 'count', expectedCount: 1 }), counted(2, 3, 1)),
    undefined,
    'it is not known how many there were at first',
  );
});
