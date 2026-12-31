import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExpectationObservation } from '../../src/types.js';
import { changedBy, checkedNumbers, expectedChange, toNumber } from '../../src/verify/checked-numbers.js';

const contains = (value: string) => ({ assertion: 'containsText', locator: '#box', value }) as const;
const visible = (locator: string) => ({ assertion: 'visible', locator }) as const;

/** What a check reads in a text in which the numbers are others. */
function readIn(check: Parameters<typeof checkedNumbers>[0], text: string): string[] | undefined {
  return new RegExp(checkedNumbers(check)!.pattern!).exec(text)?.slice(1);
}

test('the numbers of a check are read wherever they stand, and the rest of the text stays exact', () => {
  assert.deepEqual(checkedNumbers(contains('4 open · 2 done'))?.expected, [4, 2]);
  assert.deepEqual(readIn(contains('4 open · 2 done'), 'Tasks: 5 open · 12 done'), ['5', '12']);
  assert.equal(readIn(contains('4 open'), '5 closed'), undefined);
  assert.deepEqual(readIn(contains('due 4 days'), 'due17 days'), ['17'], 'over two elements');
  assert.deepEqual(readIn(contains('5'), '15'), ['15'], 'the whole number');
  assert.deepEqual(readIn(contains('$40'), 'Total $1,400.50'), ['1,400.50']);
  assert.deepEqual(readIn(contains('40 Kč'), 'Celkem 60 Kč'), ['60']);
});

test('an element named by a number is found with any other', () => {
  const button = checkedNumbers(visible('frame=#shop >> role=button[name="Tasks (2)"]'))!;
  assert.match(button.locator, /^frame=#shop >> role=button\[name=\/\^.*Tasks/);
  assert.equal(button.inName, true);
  assert.deepEqual(readIn(visible('role=button[name="Tasks (2)"]'), '- button "Tasks (13)"'), ['13']);
  assert.equal(checkedNumbers(visible('text="2 tasks"'))?.inName, false);
  assert.equal(checkedNumbers(visible('#tasks')), undefined);
});

test('numbers that name something are no quantity', () => {
  for (const text of ['INV-2026-0003', 'Order #12', 'Dec 31', '2027-01-05', '14:30'])
    assert.equal(checkedNumbers(contains(text)), undefined, text);
});

test('the elements themselves are counted', () => {
  assert.deepEqual(checkedNumbers({ assertion: 'count', locator: 'li', expectedCount: 0 }), {
    expected: [0],
    locator: 'li',
    inName: false,
  });
  assert.equal(checkedNumbers({ assertion: 'hidden', locator: 'text="2 tasks"' }), undefined);
});

test('separators of thousands and decimals are told apart', () => {
  const written = ['1,400.50', '1.400,50', '1,400', '1.400.000', '0.72', '19,90', '7'];
  assert.deepEqual(written.map(toNumber), [1400.5, 1400.5, 1400, 1400000, 0.72, 19.9, 7]);
});

test('the change is what a number was to become less what it was at first', () => {
  const change = (check: ReturnType<typeof contains>, ...values: number[]) =>
    expectedChange(check, { values, after: 0 } satisfies ExpectationObservation['numbersAtFirst']);
  assert.deepEqual(change(contains('3 open · 3 done'), 4, 2), [-1, 1]);
  assert.deepEqual(change(contains('$0.30'), 0.1), [0.2]);
  assert.deepEqual(changedBy([0.1], [0.2]), [0.3]);
  assert.equal(change(contains('3 open'), 3), undefined, 'nothing was to change');
  assert.equal(change(contains('3 open'), 3, 4), undefined);
  assert.equal(expectedChange(contains('3 open'), undefined), undefined);
});
