import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionLabel,
  leavesDocument,
  onlyChecks,
  onlyLooks,
  preparesNextStep,
  reactsLate,
  STEP_NAMES,
} from '../../src/agent/steps.js';
import { TOOL_DEFINITIONS } from '../../src/agent/tool-definitions.js';

test('every tool the agent has is a known step, and no step is left over for a tool that is gone', () => {
  assert.deepEqual([...STEP_NAMES].sort(), TOOL_DEFINITIONS.map((tool) => tool.name).sort());
});

test('every step is named for a reader', () => {
  for (const name of STEP_NAMES) assert.notEqual(actionLabel(name), name, `${name} would show under its internal name`);
});

test('a name that is not a step is shown as it is, and nothing is claimed about it', () => {
  for (const name of ['somethingElse', 'toString', '__proto__']) {
    assert.equal(actionLabel(name), name);
    for (const claim of [onlyChecks, onlyLooks, preparesNextStep, leavesDocument, reactsLate])
      assert.equal(claim(name), false);
  }
});
