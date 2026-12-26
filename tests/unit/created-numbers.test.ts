import assert from 'node:assert/strict';
import test from 'node:test';
import { CreatedNumbers } from '../../src/agent/created-numbers.js';

// A record the flow creates gets a new number on every run; a target naming that number points at an old record when
// the flow is replayed.

test('a number that first appears after the flow wrote something is the created record', () => {
  const numbers = new CreatedNumbers('- link "Order #1002"\n- contentinfo: "Server time 2026"');
  numbers.observe('- button "Place order"', false);
  numbers.observe('- status: Order #1010 confirmed', true);
  assert.deepEqual(numbers.namedIn('text="Order #1010"'), ['1010']);
  assert.deepEqual(numbers.namedIn('a[href="/orders/1010"]'), ['1010']);
});

test('a number already on a page before the write is an existing record, not a created one', () => {
  const numbers = new CreatedNumbers('- heading "Shop"');
  // The orders list is opened before anything is written, so the orders on it existed before the flow.
  numbers.observe('- link "Order #1002"', false);
  numbers.observe('- status: Profile saved', true);
  numbers.observe('- link "Order #1002"', false);
  assert.deepEqual(numbers.namedIn('a[href="/orders/1002"]'), []);
});

test('a number the agent typed itself, never shown on a page, is not a created record', () => {
  // An id-swap test navigates to an identifier it guessed.
  const numbers = new CreatedNumbers('- heading "Orders"');
  numbers.observe('- status: Saved', true);
  assert.deepEqual(numbers.namedIn('http://localhost:4173/orders/1001'), []);
});

test('nothing is created before the flow writes, and short numbers are not record numbers', () => {
  const numbers = new CreatedNumbers('- heading "Shop"');
  numbers.observe('- link "Order #1010"', false);
  assert.deepEqual(numbers.namedIn('text="Order #1010"'), []);
  numbers.observe('- status: Page 2 of 12 saved, 3 items', true);
  assert.deepEqual(numbers.namedIn('text="Page 2" >> nth=12'), []);
});
