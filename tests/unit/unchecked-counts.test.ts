import assert from 'node:assert/strict';
import test from 'node:test';
import type { LoopStep } from '../../src/agent/loop-types.js';
import { uncheckedCounts } from '../../src/agent/unchecked-counts.js';
import type { ExpectationObservation } from '../../src/types.js';

const page = (...lines: string[]) => ({ url: 'https://app.example/', snapshot: lines.join('\n') });
const step = (result: LoopStep['result']): LoopStep => ({ toolCall: { name: 'click', input: {} }, result });
const start = page('- button "Tasks (1)"', '- button "Notes (3)"', '- text: 5 minutes ago', '- text: Order 1010');
const saved = step(page('- button "Tasks (2)"', '- button "Notes (3)"', '- text: 7 minutes ago', '- text: Order 1011'));
const saves = (other: LoopStep) => other === saved;

function checked(check: Partial<ExpectationObservation>): LoopStep {
  const expectation = {
    expectationIndex: 1,
    status: 'met',
    assertion: 'visible',
    detail: 'It held.',
    ...check,
  } as const;
  return { toolCall: { name: 'verifyExpectation', input: {} }, result: { ...saved.result!, expectation } };
}

const counts = [
  { before: 'Tasks (1)', now: 'Tasks (2)' },
  { before: 'Notes (3)', now: 'Notes (3)' },
];

test('counts that no check looked at are told with what they said before, the changed ones first', () => {
  assert.deepEqual(uncheckedCounts(start, [saved], saves), counts);
  assert.deepEqual(uncheckedCounts(start, [saved, checked({ locator: 'text="Milk"' })], saves), counts);
  const rows = checked({ assertion: 'count', locator: 'li', expectedCount: 2 });
  assert.deepEqual(uncheckedCounts(start, [saved, rows], saves), counts, 'the rows say nothing about the button');
});

test('nothing is asked once a check read a number, or when nothing was saved', () => {
  const looked = { locator: 'role=button[name="Tasks (2)"]' };
  assert.deepEqual(uncheckedCounts(start, [saved, checked(looked)], saves), []);
  assert.deepEqual(uncheckedCounts(start, [saved, checked({ ...looked, status: 'violated' })], saves), []);
  const before = { ...checked(looked), result: { ...checked(looked).result!, snapshot: start.snapshot } };
  assert.deepEqual(uncheckedCounts(start, [before, saved], saves), counts, 'that was before it was saved');
  assert.deepEqual(
    uncheckedCounts(start, [saved], () => false),
    [],
  );
});

test('only a count that was on the same page before is told', () => {
  const elsewhere = step({ ...saved.result!, url: 'https://app.example/tasks/1' });
  assert.deepEqual(uncheckedCounts(start, [saved, elsewhere], saves), []);
  assert.deepEqual(uncheckedCounts(page('- heading "Tasks"'), [saved], saves), []);
  const twice = page('- text: 1 open', '- text: 2 open');
  assert.deepEqual(
    uncheckedCounts(twice, [step(twice)], () => true),
    [],
    'it is not clear which one it was',
  );
});
