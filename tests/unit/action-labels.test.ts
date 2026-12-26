import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTION_LABELS, actionLabel } from '../../src/agent/action-labels.js';
import { TOOL_DEFINITIONS } from '../../src/agent/tool-definitions.js';

test('every tool the agent has is named for a reader, and no label is left over for a tool that is gone', () => {
  const tools = TOOL_DEFINITIONS.map((tool) => tool.name).sort();
  assert.deepEqual(Object.keys(ACTION_LABELS).sort(), tools);
  for (const tool of tools) assert.notEqual(actionLabel(tool), tool, `${tool} would show under its internal name`);
});

test('a name that is not a tool is shown as it is', () => {
  assert.equal(actionLabel('somethingElse'), 'somethingElse');
});
