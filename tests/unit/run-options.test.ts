import assert from 'node:assert/strict';
import test from 'node:test';
import { validateConfig } from '../../src/config.js';
import { assertRunnable, defaultRunOptions, optionsFromConfig } from '../../src/execution/run-options.js';

const inConfigFolder = (path: string) => `/config/${path}`;

test('a config gives only the options it sets, with its paths resolved', () => {
  const config = validateConfig(
    { version: 1, url: 'https://shop.test', maxSteps: 7, auth: { storageState: 'state.json' } },
    'test',
  );
  assert.deepEqual(optionsFromConfig(config, inConfigFolder), {
    url: 'https://shop.test',
    maxSteps: 7,
    storageStatePath: '/config/state.json',
    accounts: {},
  });
});

test('URL rules can stand in the config itself', () => {
  const safety = {
    allow: ['https://shop.test/api/cart'],
    block: ['https://shop.test/admin/**'],
    ignoreBlocked: ['https://shop.test/visits'],
  };
  const config = validateConfig({ version: 1, safety }, 'test');
  assert.deepEqual(optionsFromConfig(config, inConfigFolder).safetyRules, safety);
  assert.throws(
    () => validateConfig({ version: 1, safety: { allow: 'https://shop.test' } }, 'test'),
    /safety\.allow must be a list of strings/,
  );
});

test('the command that restores the data runs in the folder of the config, and only between personas in turn', () => {
  const options = optionsFromConfig(validateConfig({ version: 1, restoreData: './reset.sh' }, 'test'), inConfigFolder);
  assert.deepEqual(options.restoreData, { command: './reset.sh', directory: '/config/.' });
  for (const restoreData of ['', ['./reset.sh'], 5]) {
    assert.throws(() => validateConfig({ version: 1, restoreData }, 'test'), /restoreData must be a command/);
  }
  const run = { ...defaultRunOptions(), url: 'https://shop.test', restoreData: options.restoreData };
  assert.doesNotThrow(() => assertRunnable(run));
  assert.throws(() => assertRunnable({ ...run, maxConcurrentPersonas: 2 }), /one after another/);
});

test('options are refused when a run names no known persona or has expectations without a scope', () => {
  const options = { ...defaultRunOptions(), url: 'https://shop.test' };
  assert.doesNotThrow(() => assertRunnable(options));
  assert.throws(() => assertRunnable({ ...options, runs: [{ name: 'x', persona: 'nobody' }] }), /Unknown persona/);
  assert.throws(() => assertRunnable({ ...options, expectations: ['It works'] }), /no scope/);
});
