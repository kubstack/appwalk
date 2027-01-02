import assert from 'node:assert/strict';
import test from 'node:test';
import { TOOL_DEFINITIONS } from '../../src/agent/tool-definitions.js';
import { PERSONAS } from '../../src/agent/personas.js';
import { buildSystemPrompt } from '../../src/agent/system-prompt.js';

const promptFor = (personaName?: string, expectations: string[] = []) =>
  buildSystemPrompt(20, false, personaName ? PERSONAS[personaName] : undefined, undefined, expectations);

const FINDING_EVIDENCE = /record it with `verifyExpectation` as a check of what should be true instead/;

test('a persona that expects the application to refuse is told to record a check that fails on what got through', () => {
  for (const name of ['iris', 'dana', 'freddie']) {
    assert.match(promptFor(name), FINDING_EVIDENCE, name);
  }
  assert.match(promptFor('iris', ['Orders of other customers are not shown']), FINDING_EVIDENCE);
});

test('the finding note is left out where a met check means something else', () => {
  // Exploration and journey personas complete flows, and a met check is their success; for a preservation
  // challenge a met check confirms that nothing was committed, the opposite of a finding.
  for (const name of [undefined, 'wade', 'della']) {
    assert.doesNotMatch(promptFor(name), FINDING_EVIDENCE, name ?? 'default');
  }
});

test('a record the flow itself created is not reached by its id', () => {
  assert.match(promptFor(), /a record the current flow itself just created .* gets a new id on every run/s);
});

test('a flow is told to build on what it created, not on state left by someone else', () => {
  assert.match(promptFor(), /already holds something this flow did not put there/);
  assert.match(promptFor('tara'), /already holds something this flow did not put there/);
});

test('a created record is reached at the end of its list, not at a position that shifts', () => {
  assert.match(promptFor(), /`nth=0` or `nth=-1`/);
});

test('a persona may use every action its brief names', () => {
  const actions = new Set<string>(TOOL_DEFINITIONS.map(({ name }) => name));
  for (const [key, { goal, forbiddenTools = [], coreActionTypes = [] }] of Object.entries(PERSONAS)) {
    for (const action of coreActionTypes) assert.ok(actions.has(action), `${key}: ${action}`);
    for (const [, action] of goal.matchAll(/use(?: the)? `(\w+)`/gi)) {
      assert.ok(actions.has(action!) && !forbiddenTools.includes(action!), `${key}: ${action}`);
    }
  }
});

test('the agent is told when the data is restored before every flow', () => {
  const told = /restored before every flow/;
  assert.doesNotMatch(buildSystemPrompt(20, false), told);
  assert.match(buildSystemPrompt(20, false, undefined, undefined, undefined, undefined, true), told);
});
