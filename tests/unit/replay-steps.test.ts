import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedObservations, extractActions, type ReplayableStep } from '../../src/verify/replay.js';

const step = (overrides: Partial<ReplayableStep>): ReplayableStep => ({ ...overrides });

test('actions are the successful tool calls, with the inputs exactly as the agent gave them', () => {
  const steps = [
    step({ toolCall: { name: 'fill', input: { locator: '#email', value: 'qa.tester@example.com' } } }),
    step({ toolCall: { name: 'click', input: { locator: '#missing' } }, error: 'Timeout' }),
    step({ toolCall: { name: 'click', input: { locator: '#go' } } }),
    step({ toolCall: { name: 'flowComplete', input: { summary: 'done' } } }),
    step({}),
  ];

  assert.deepEqual(extractActions(steps), [
    { id: 'replay-0', name: 'fill', input: { locator: '#email', value: 'qa.tester@example.com' } },
    { id: 'replay-1', name: 'click', input: { locator: '#go' } },
  ]);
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
