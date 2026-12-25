import assert from 'node:assert/strict';
import test from 'node:test';
import { applyConfig, parseArgs } from '../../src/cli/args.js';
import { configurationDetails, renderConfiguration, resolvedRuns } from '../../src/cli/configuration-log.js';
import { createPersonaRuns } from '../../src/cli/orchestrate.js';
import { Redactor } from '../../src/security/redaction.js';

const resolve = (...extra: string[]) =>
  applyConfig(parseArgs(['run', 'https://example.test', '--provider', 'openai', '--model', 'm', ...extra]));

test('a stored session beats credentials in the panel, as it does when the run starts', () => {
  const args = resolve('-e', 'qa@example.test', '-p', 'secret', '--storage-state', 'state.json');
  const panel = renderConfiguration(args, new Redactor(), false);
  assert.match(panel, /authentication\s+storage state/);
  assert.doesNotMatch(panel, /credentials/);
  assert.equal((configurationDetails(args).auth as { method: string }).method, 'storageState');
  assert.match(
    renderConfiguration(resolve('-e', 'qa@example.test', '-p', 'secret'), new Redactor(), false),
    /credentials \(qa@example.test\)/,
  );
  assert.match(renderConfiguration(resolve(), new Redactor(), false), /authentication\s+anonymous/);
});

test('the runs listed are the runs the execution starts, under the same names', () => {
  for (const extra of [[], ['--persona', 'noah']]) {
    const args = resolve(...extra);
    assert.deepEqual(
      resolvedRuns(args).map((run) => run.name),
      createPersonaRuns(args).map((run) => run.name),
    );
  }
  assert.equal(resolvedRuns(resolve())[0]?.name, 'default');
  assert.equal(resolvedRuns(resolve('--persona', 'noah'))[0]?.name, 'noah baseline');
});

test('a run that signs in as a named account shows how that account signs in', () => {
  const args = resolve();
  args.accounts = { admin: { storageState: 'admin.json' }, buyer: { email: 'b@example.test', password: 'x' } };
  args.runs = [{ name: 'as admin', account: 'admin' }, { name: 'as buyer', account: 'buyer' }, { name: 'as default' }];
  const panel = renderConfiguration(args, new Redactor(), false);
  assert.match(panel, /account\s+admin: storage state/);
  assert.match(panel, /account\s+buyer: credentials \(b@example.test\)/);
  assert.equal(panel.match(/account\s/g)?.length, 2, 'the default account is not repeated');
});
