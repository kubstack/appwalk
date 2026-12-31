import assert from 'node:assert/strict';
import test from 'node:test';
import { entersData } from '../../src/agent/entering.js';

test('texts and files are entered, clicks and keys that write nothing are not', () => {
  const enters = (name: string, input: Record<string, unknown> = {}) => entersData({ name, input });
  assert.ok(enters('fill', { value: 'a' }));
  assert.ok(enters('uploadFile'));
  assert.ok(enters('handleDialog', { behavior: 'accept', text: 'a' }));
  for (const key of ['a', 'Z', '7', '@', 'ž', 'Shift+a', 'KeyA', 'Digit1']) {
    assert.ok(enters('pressKey', { key }), key);
    assert.ok(enters('burst', { action: 'pressKey', key }), key);
  }
  for (const key of ['Enter', 'Tab', 'Escape', 'ArrowDown', 'Control+a', 'F5']) {
    assert.ok(!enters('pressKey', { key }), key);
  }
  assert.ok(!enters('handleDialog', { behavior: 'accept' }));
  assert.ok(!enters('burst', { action: 'click' }));
  for (const name of ['click', 'select', 'check', 'navigate', 'scroll']) assert.ok(!enters(name), name);
});
