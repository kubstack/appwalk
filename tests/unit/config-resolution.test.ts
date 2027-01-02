import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { applyConfig, parseArgs } from '../../src/cli/args.js';
import { loadAppwalkConfig } from '../../src/config.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const REFERENCE = (name: string): string => '$' + '{' + name + '}';

function withConfig(lines: string[], run: (path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-resolution-'));
  const path = join(directory, 'config.yaml');
  try {
    writeFileSync(
      path,
      ['version: 1', 'url: https://example.test', 'provider: openai', 'model: test-model', ...lines].join('\n'),
    );
    run(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function usageExit(run: () => unknown): { message: string; code?: number } {
  const original = { exit: process.exit, error: console.error };
  const result: { message: string; code?: number } = { message: '' };
  process.exit = ((code?: number) => {
    result.code = code;
    throw new Error('exit');
  }) as typeof process.exit;
  console.error = (...parts: unknown[]) => {
    result.message += `${parts.join(' ')}\n`;
  };
  try {
    assert.throws(run, /exit/);
  } finally {
    process.exit = original.exit;
    console.error = original.error;
  }
  return result;
}

test('an environment reference is a name of letters, digits and _, in either case, and a mistake is not passed on', () => {
  process.env.appwalk_test_model = 'lower-case-model';
  try {
    withConfig([`scope: ${REFERENCE('appwalk_test_model')}`], (path) => {
      assert.equal(loadAppwalkConfig(path).scope, 'lower-case-model');
    });
    withConfig([`scope: ${REFERENCE('my-model')}`], (path) => {
      assert.throws(() => loadAppwalkConfig(path), /needs a name of letters, digits and _, got "my-model"/);
    });
    withConfig([`scope: ${REFERENCE('')}`], (path) => {
      assert.throws(() => loadAppwalkConfig(path), /got ""/);
    });
    withConfig([`scope: $${REFERENCE('NOT_EXPANDED')}`], (path) => {
      assert.equal(loadAppwalkConfig(path).scope, REFERENCE('NOT_EXPANDED'));
    });
    withConfig([`scope: ${REFERENCE('APPWALK_SURELY_UNSET')}`], (path) => {
      assert.throws(() => loadAppwalkConfig(path), /Environment variable APPWALK_SURELY_UNSET is not set/);
    });
  } finally {
    delete process.env.appwalk_test_model;
  }
});

test('the command that restores the data keeps its variables, for the shell that runs it', () => {
  const command = `restore --token ${REFERENCE('APPWALK_SURELY_UNSET:-none')}`;
  withConfig([`restoreData: ${command}`], (path) => assert.equal(loadAppwalkConfig(path).restoreData, command));
});

test('paths written in a config are relative to the config, whatever directory the command runs in', () => {
  withConfig(
    [
      'output: ./results',
      'auth:',
      '  storageState: ./session.json',
      'safety:',
      '  config: ./rules.json',
      'accounts:',
      '  admin:',
      '    storageState: ./admin-session.json',
    ],
    (path) => {
      const directory = dirname(resolve(path));
      const args = applyConfig(parseArgs(['run', '--config', path]));
      assert.equal(args.output, join(directory, 'results'));
      assert.equal(args.storageStatePath, join(directory, 'session.json'));
      assert.equal(args.safetyConfigPath, join(directory, 'rules.json'));
      assert.equal(args.accounts.admin?.storageState, join(directory, 'admin-session.json'));
      const onCommandLine = applyConfig(
        parseArgs(['run', '--config', path, '-o', './mine', '--storage-state', 's.json']),
      );
      assert.equal(onCommandLine.output, './mine', 'a path on the command line is relative to where it was typed');
      assert.equal(onCommandLine.storageStatePath, 's.json');
    },
  );
});

test('a global expectation is enough when every run that has it has a scope; a run without one is named', () => {
  withConfig(
    [
      'expect:',
      '  - the cart total is shown',
      'runs:',
      '  - name: first',
      '    scope: checkout',
      '  - name: second',
      '    scope: search',
    ],
    (path) => {
      assert.doesNotThrow(() => applyConfig(parseArgs(['run', '--config', path])));
    },
  );
  withConfig(
    ['expect:', '  - the cart total is shown', 'runs:', '  - name: first', '    scope: checkout', '  - name: second'],
    (path) => {
      const result = usageExit(() => applyConfig(parseArgs(['run', '--config', path])));
      assert.match(result.message, /Run "second" has expectations but no scope/);
      assert.equal(result.code, EXIT_CODES.executionError);
    },
  );
  withConfig(['expect:', '  - the cart total is shown'], (path) => {
    assert.match(
      usageExit(() => applyConfig(parseArgs(['run', '--config', path]))).message,
      /The run has expectations but no scope/,
    );
  });
  const cli = usageExit(() =>
    applyConfig(parseArgs(['run', 'https://example.test', '--provider', 'openai', '--model', 'm', '--expect', 'x'])),
  );
  assert.match(cli.message, /The run has expectations but no scope/);
});
