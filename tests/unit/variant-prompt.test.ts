import assert from 'node:assert/strict';
import test from 'node:test';
import { responseVariantPrompt } from '../../src/response/variant-prompt.js';
import type { ExpectationObservation } from '../../src/types.js';

const fixtures = [
  {
    method: 'GET',
    url: 'https://shop.example/api/orders',
    status: 200,
    body: { orders: [{ id: 1, status: 'shipped' }] },
  },
];

const listShowsShipped: ExpectationObservation = {
  expectationIndex: 1,
  status: 'met',
  assertion: 'containsText',
  locator: 'main >> role=listitem >> nth=0',
  value: 'shipped',
  detail: '',
};

// A derived scenario replays the whole flow, its own checks included; a patch that changes what one of them reads
// makes the scenario fail before its new expectation is even reached.
test("the planner is shown the flow's own checks and told to leave what they read", () => {
  const prompt = responseVariantPrompt('Review orders', fixtures, 3, '', [], [listShowsShipped]);
  assert.match(prompt, /containsText main >> role=listitem >> nth=0 "shipped"/);
  assert.match(prompt, /Do not patch a value that one of these checks reads/);
});

test('a flow without checks says so instead of listing nothing', () => {
  const prompt = responseVariantPrompt('Review orders', fixtures, 3, '', [], []);
  assert.match(prompt, /The flow recorded no checks of its own\./);
  assert.doesNotMatch(prompt, /Do not patch a value that one of these checks reads/);
});
