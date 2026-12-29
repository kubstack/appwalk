import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedObservations, extractActions, stepTimeoutMs, type ReplayableStep } from '../../src/verify/replay.js';

const step = (overrides: Partial<ReplayableStep>): ReplayableStep => ({ ...overrides });

test('actions are the successful tool calls, with the inputs exactly as the agent gave them', () => {
  const steps = [
    step({
      toolCall: { name: 'fill', input: { locator: '#email', value: 'qa.tester@example.com' } },
      elapsedMs: 1000,
    }),
    step({ toolCall: { name: 'click', input: { locator: '#missing' } }, error: 'Timeout', elapsedMs: 9000 }),
    step({ toolCall: { name: 'click', input: { locator: '#go' } }, elapsedMs: 3000 }),
    step({ toolCall: { name: 'flowComplete', input: { summary: 'done' } } }),
    step({}),
  ];

  const actions = extractActions(steps);
  assert.deepEqual(actions, [
    { id: 'replay-0', name: 'fill', input: { locator: '#email', value: 'qa.tester@example.com' }, recordedMs: 1000 },
    { id: 'replay-1', name: 'click', input: { locator: '#go' }, recordedMs: 12000 },
  ]);
  // The application had twelve seconds until the click worked, failed attempt included; a replay gives it half as much
  // again, because it does not take exactly as long every time.
  assert.deepEqual(actions.map(stepTimeoutMs), [5000, 18000]);
  assert.equal(stepTimeoutMs({ ...actions[1]!, recordedMs: 600_000 }), 30_000);
});

test('the expected observations come from the expectation inputs plus the status the agent saw', () => {
  const steps = [
    step({
      toolCall: {
        name: 'verifyExpectation',
        input: {
          expectationIndex: 2,
          assertion: 'containsText',
          locator: '#who',
          value: 'Signed in as qa.tester@example.com',
        },
      },
      result: { expectation: { status: 'met', detail: 'Locator #who contains the expected text.' } },
    }),
    step({
      toolCall: {
        name: 'verifyExpectation',
        input: { expectationIndex: 1, assertion: 'count', locator: 'li', expectedCount: 3 },
      },
      result: { expectation: { status: 'violated', detail: 'Locator count is 2, expected 3.' } },
    }),
    // A failed check, a check with no recorded outcome, and other tools contribute nothing.
    step({
      toolCall: { name: 'verifyExpectation', input: { expectationIndex: 3, assertion: 'visible', locator: '#x' } },
      error: 'boom',
    }),
    step({
      toolCall: { name: 'verifyExpectation', input: { expectationIndex: 4, assertion: 'visible', locator: '#y' } },
    }),
    step({
      toolCall: { name: 'click', input: { locator: '#go' } },
      result: { expectation: { status: 'met', detail: '' } },
    }),
  ];

  assert.deepEqual(expectedObservations(steps), [
    {
      expectationIndex: 2,
      status: 'met',
      assertion: 'containsText',
      locator: '#who',
      value: 'Signed in as qa.tester@example.com',
      expectedCount: undefined,
      detail: 'Locator #who contains the expected text.',
    },
    {
      expectationIndex: 1,
      status: 'violated',
      assertion: 'count',
      locator: 'li',
      value: undefined,
      expectedCount: 3,
      detail: 'Locator count is 2, expected 3.',
    },
  ]);
});
