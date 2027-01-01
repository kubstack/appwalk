import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBothWays } from './explored-batch.js';

// The navigations a test makes before its flow, per test, in order. A trailing slash on the entry URL is not a
// difference worth reporting, so it is dropped.
function navigationsByTest(spec: string): Record<string, string[]> {
  const byTest: Record<string, string[]> = {};
  let current: string[] | undefined;
  for (const line of spec.split('\n')) {
    const title = /^test\('(?:run-\d+: )?([^']+)'/.exec(line.trim());
    if (title) byTest[title[1]!] = current = [];
    const navigation = /await page\.goto\('([^']+)'\)|await (loginWithConfiguredCredentials)\(page/.exec(line);
    if (navigation && current) {
      current.push((navigation[1] ?? navigation[2])!.replace(/^(https:\/\/example\.test)\/$/, '$1'));
    }
  }
  return byTest;
}

for (const [label, extraArgs] of [
  ['anonymous', []],
  ['with a login', ['-e', 'user@example.test', '-p', 'secret']],
] as const) {
  test(`${label}: run and generate navigate identically for every flow of a multi-run exploration`, () => {
    const { runSpec, generateSpec } = generateBothWays({ runs: 2, flowsPerRun: 2, extraArgs: [...extraArgs] });
    const fromRun = navigationsByTest(runSpec);
    assert.equal(Object.keys(fromRun).length, 4);
    assert.deepEqual(navigationsByTest(generateSpec), fromRun);
  });
}

test('a later flow opens the entry page first, which the first flow of every run starts on', () => {
  const { generateSpec } = generateBothWays({ runs: 2, flowsPerRun: 2 });
  const byTest = navigationsByTest(generateSpec);
  assert.deepEqual(byTest['run-2 flow 1'], ['https://example.test']);
  assert.deepEqual(byTest['run-2 flow 2'], ['https://example.test', 'https://example.test/dash']);
});

test('run and generate name the same sign-in for every test, one for each run', () => {
  const { runSpec, generateSpec } = generateBothWays({
    runs: 2,
    flowsPerRun: 2,
    extraArgs: ['-e', 'user@example.test', '-p', 'secret'],
  });
  const signIns = (spec: string) => [...spec.matchAll(/\{ name: '(run-\d+-sign-in-\d+)'/g)].map(([, name]) => name);
  const [first, second] = [1, 2].map((run) => `run-${run}-sign-in-1`);
  assert.deepEqual(signIns(runSpec), [first, first, second, second]);
  assert.deepEqual(signIns(generateSpec), signIns(runSpec));
});
