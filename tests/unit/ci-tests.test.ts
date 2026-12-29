import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

test('CI and `npm test` each run every test file once', () => {
  const all = globSync('tests/**/*.test.ts').sort();
  const filesOf = (patterns: string[]) => patterns.flatMap((pattern) => globSync(pattern)).sort();

  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const groups: Array<{ files: string }> = ci.jobs.tests.strategy.matrix.include;
  assert.deepEqual(filesOf(groups.flatMap(({ files }) => files.split(' '))), all);

  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const run: string = `${scripts['test:unit']} ${scripts['test:e2e']}`;
  assert.deepEqual(filesOf(run.split(' ').filter((word) => word.startsWith('tests/'))), all);
});
