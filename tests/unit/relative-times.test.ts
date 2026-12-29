import assert from 'node:assert/strict';
import test from 'node:test';
import type { NamedStep } from '../../src/verify/own-names.js';
import { withoutRelativeTimes } from '../../src/verify/relative-times.js';

/** The locator of a click as it runs again, after a step that left a page with these buttons. */
function clicked(name: string, others: string[] = [], position = '', tool = 'click'): unknown {
  const snapshot = [name, ...others].map((button) => `- button "${button}"`).join('\n');
  const opened: NamedStep = {
    toolCall: { name: 'reload', input: {} },
    result: { url: 'http://app.test/', snapshot },
  };
  const click = { toolCall: { name: tool, input: { locator: `role=button[name="${name}"]${position}` } } };
  return withoutRelativeTimes([opened, click])[1]!.toolCall!.input.locator;
}

test('an element named by a relative time is looked for by the rest of its name', () => {
  assert.equal(clicked('Due date in 3 minutes'), 'role=button[name=/^Due date .+$/]');
  assert.equal(clicked('Due date in a month'), 'role=button[name=/^Due date .+$/]');
  assert.equal(clicked('Edited 3m ago (you) 1/2'), 'role=button[name=/^Edited .+ \\(you\\) 1\\/2$/]');
  assert.equal(clicked('Termín za 3 minuty'), 'role=button[name=/^Termín .+$/]');
  assert.equal(clicked('Fällig vor einer Stunde'), 'role=button[name=/^Fällig .+$/]');
  const twice = clicked('Due in 2 days', ['Due in 2 days'], ' >> nth=1');
  assert.equal(twice, 'role=button[name=/^Due .+$/] >> nth=1');
});

test('a name stays as it is when the rest of it would not tell the element apart', () => {
  const name = 'Remind in 5 minutes';
  assert.equal(clicked(name, ['Remind in 10 minutes']), `role=button[name="${name}"]`);
  assert.equal(clicked('in 3 days'), 'role=button[name="in 3 days"]');
});

test('a name without a relative time, and what a check looks for, stay as they are', () => {
  for (const name of ['Page 2', 'Order 3 days', 'Sign in with Google', 'Add an item'])
    assert.equal(clicked(name), `role=button[name="${name}"]`);
  assert.equal(clicked('Due in 2 days', [], '', 'verifyExpectation'), 'role=button[name="Due in 2 days"]');
});
