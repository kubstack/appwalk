import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generateBothWays } from './explored-batch.js';

// Runs may sign in as different accounts. The generated tests must sign in as the account their flow was explored
// under, and `run` and `generate` must agree on that.

const ACCOUNTS = {
  alice: { email: 'alice@example.test', password: 'alice-secret-1' },
  bob: { email: 'bob@example.test', password: 'bob-secret-2' },
};

/** The account each test signs in as, by test title, read from the login call in its code. */
function loginsByTest(spec: string): Record<string, string | undefined> {
  const byTest: Record<string, string | undefined> = {};
  let current: string | undefined;
  for (const line of spec.split('\n')) {
    const title = /^\s*test\('(?:run-\d+: )?([^']+)'/.exec(line);
    if (title) {
      current = title[1]!;
      byTest[current] = undefined;
    }
    const login = /loginWithConfiguredCredentials\(page, '([^']+)', \[/.exec(line);
    if (login && current) byTest[current] = login[1];
  }
  return byTest;
}

test('each run is generated as the account it was explored under, by both run and generate', () => {
  const { runSpec, generateSpec } = generateBothWays({
    runs: 2,
    accounts: ACCOUNTS,
    runAccounts: ['alice', 'bob'],
    generateWithConfig: true,
  });
  const expected = { 'run-1 flow 1': 'alice', 'run-2 flow 1': 'bob' };
  assert.deepEqual(loginsByTest(runSpec), expected);
  assert.deepEqual(loginsByTest(generateSpec), expected);
});

test('the tests of a run without a login stay signed out next to those that sign in', () => {
  const { runSpec, generateSpec, manifest } = generateBothWays({
    runs: 2,
    accounts: ACCOUNTS,
    runAccounts: ['alice', 'nobody'],
    generateWithConfig: true,
  });
  const expected = { 'run-1 flow 1': 'alice', 'run-2 flow 1': undefined };
  assert.deepEqual(loginsByTest(runSpec), expected);
  assert.deepEqual(loginsByTest(generateSpec), expected);
  assert.equal(manifest.runs[1]?.auth, 'anonymous');
});

test('the credentials file holds every account and nothing else is written with a password', () => {
  const { runSecrets, generateSecrets, manifestText, runSpec, generateSpec } = generateBothWays({
    runs: 2,
    accounts: ACCOUNTS,
    runAccounts: ['alice', 'bob'],
    generateWithConfig: true,
  });
  const expected = {
    accounts: {
      alice: { username: 'alice@example.test', password: 'alice-secret-1' },
      bob: { username: 'bob@example.test', password: 'bob-secret-2' },
    },
  };
  assert.deepEqual(JSON.parse(runSecrets!), expected);
  assert.deepEqual(JSON.parse(generateSecrets!), expected);
  for (const text of [manifestText, runSpec, generateSpec]) {
    assert.doesNotMatch(text, /alice-secret-1|bob-secret-2|alice@example|bob@example/);
  }
});

test('the manifest records which account each run signed in as and how, never the login itself', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-account-manifest-'));
  try {
    const sessionPath = join(directory, 'carol-state.json');
    writeFileSync(sessionPath, JSON.stringify({ cookies: [], origins: [] }));
    const { manifest, manifestText } = generateBothWays({
      runs: 3,
      accounts: { ...ACCOUNTS, carol: { storageState: sessionPath } },
      runAccounts: ['alice', 'carol'],
      generateWithConfig: true,
    });
    assert.deepEqual(
      manifest.runs.map((run) => [run.account, run.auth]),
      [
        ['alice', 'credentials'],
        ['carol', 'storageState'],
        ['default', 'anonymous'],
      ],
    );
    assert.doesNotMatch(manifestText, /alice-secret-1|alice@example|carol-state/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a run that was anonymous stays anonymous next to a run that signed in', () => {
  const { runSpec, generateSpec } = generateBothWays({
    runs: 2,
    accounts: ACCOUNTS,
    runAccounts: ['default', 'bob'],
    generateWithConfig: true,
  });
  const expected = { 'run-1 flow 1': undefined, 'run-2 flow 1': 'bob' };
  assert.deepEqual(loginsByTest(runSpec), expected);
  assert.deepEqual(loginsByTest(generateSpec), expected);
});

test('generate needs every account a selected run signed in as, and names the one that is missing', () => {
  assert.throws(
    () => generateBothWays({ runs: 1, accounts: ACCOUNTS, runAccounts: ['alice'] }),
    /Run "run-1" signed in as account "alice" \(credentials\).*Define it under accounts in --config/,
  );
  assert.throws(
    () => generateBothWays({ runs: 1, accounts: ACCOUNTS, runAccounts: ['bob'], generateWithConfig: false }),
    /account "bob"/,
  );
});

test('the default account is asked for again with the usual options, or with the config', () => {
  assert.throws(
    () => generateBothWays({ extraArgs: ['-e', 'main@example.test', '-p', 'main-secret'], generateArgs: [] }),
    /signed in as account "default" \(credentials\).*Pass -e\/-p or --storage-state, or define auth in --config/,
  );
});

test('an account that signs in with a stored session gets its own session file and its own test block', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-account-session-'));
  try {
    const sessionPath = join(directory, 'bob-state.json');
    writeFileSync(sessionPath, JSON.stringify({ cookies: [], origins: [] }));
    const { runSpec, generateSpec } = generateBothWays({
      runs: 2,
      accounts: { alice: ACCOUNTS.alice, bob: { storageState: sessionPath } },
      runAccounts: ['alice', 'bob'],
      generateWithConfig: true,
    });
    for (const spec of [runSpec, generateSpec]) {
      assert.match(
        spec,
        /test\.describe\('bob', \(\) => \{\n {2}test\.use\(\{ storageState: \(\{\}, use\) => use\(suiteFile\('\.storage-state\.bob\.json'\)\) \}\);/,
      );
      assert.equal(spec.match(/test\.use\(\{ storageState/g)?.length, 1, 'only the account with a session sets one');
      assert.deepEqual(loginsByTest(spec), { 'run-1 flow 1': 'alice', 'run-2 flow 1': undefined });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
