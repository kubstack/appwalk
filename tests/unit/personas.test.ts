import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PERSONA_GROUPS, personaGroupOf, PERSONAS } from '../../src/agent/personas.js';

test('every persona belongs to exactly one group', () => {
  const keys = PERSONA_GROUPS.flatMap((group) => Object.keys(group.personas));
  assert.deepEqual([...new Set(keys)], keys, 'a name used twice would hide one of the personas');
  assert.deepEqual(Object.keys(PERSONAS), keys);
  assert.equal(personaGroupOf('freddie')?.title, 'Input');
  assert.equal(personaGroupOf('toString'), undefined);
});

test('the documentation lists the same groups, personas and intents as the code', async () => {
  const docs = await readFile(new URL('../../docs/personas.md', import.meta.url), 'utf8');
  const documented = docs
    .split(/^### /m)
    .slice(1)
    .map((section) => ({
      title: section.split('\n')[0],
      question: section.split('\n')[2],
      personas: [...section.matchAll(/^\| `(\w+)` *\| (\w+)/gm)].map(([, key, intent]) => [key, intent]),
    }));
  const defined = PERSONA_GROUPS.map(({ title, question, personas }) => ({
    title,
    question,
    personas: Object.entries(personas).map(([key, { intent }]) => [key, intent]),
  }));
  assert.deepEqual(documented, defined);
});

test('freddie is told to try a value made only of spaces, not just to judge one', () => {
  const goal = PERSONAS.freddie?.goal ?? '';
  const valuesToTry = goal.slice(0, goal.indexOf('You are done with one attempt'));
  assert.match(valuesToTry, /only spaces in a required field/);
});
