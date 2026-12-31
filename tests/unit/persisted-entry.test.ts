import assert from 'node:assert/strict';
import test from 'node:test';
import { toPersistedAddress, toPersistedEntry } from '../../src/execution/persisted-entry.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import { findCredentialReferences, restoreLiteralText } from '../../src/security/credential-references.js';
import { Redactor } from '../../src/security/redaction.js';

const credentials = { username: 'qa.tester@example.com', password: 's3cretpass-9X' };
const redactor = new Redactor([credentials.username, credentials.password, 'sk-provider-key-123']);

function entry(overrides: Partial<EvidenceEntry>): EvidenceEntry {
  return {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    network: [],
    console: [],
    ...overrides,
  } as EvidenceEntry;
}

test('a value typed from the login account is kept as a reference, not blanked and not written out', () => {
  const persisted = toPersistedEntry(
    entry({
      toolCall: { name: 'fill', input: { locator: 'role=textbox[name="Note"]', value: 'qa.tester@example.com' } },
      result: { url: 'https://app.test/shop', snapshot: '- text: Signed in as qa.tester@example.com' },
    }),
    redactor,
    credentials,
  );

  assert.equal(persisted.toolCall!.input.value, '{{credential:username}}');
  assert.doesNotMatch(JSON.stringify(persisted), /qa\.tester@example\.com/);
  assert.match(persisted.result!.snapshot, /Signed in as \[REDACTED\]/, 'page content is still just redacted');
});

test('the recorded expectation follows the referenced input, since the loop had already blanked its own copy', () => {
  const persisted = toPersistedEntry(
    entry({
      toolCall: {
        name: 'verifyExpectation',
        input: {
          expectationIndex: 1,
          assertion: 'containsText',
          locator: '#who',
          value: 'Signed in as qa.tester@example.com',
        },
      },
      result: {
        url: 'https://app.test/shop',
        snapshot: '-',
        // What the loop leaves behind: its redactor already blanked the account out of the value.
        expectation: {
          expectationIndex: 1,
          status: 'met',
          assertion: 'containsText',
          locator: '#who',
          value: 'Signed in as [REDACTED]',
          detail: 'Locator #who contains the expected text.',
        },
      },
    }),
    redactor,
    credentials,
  );

  assert.equal(persisted.result!.expectation!.value, 'Signed in as {{credential:username}}');
  assert.equal(persisted.result!.expectation!.status, 'met', 'only the echoed input fields are rewritten');
  assert.equal(persisted.result!.expectation!.detail, 'Locator #who contains the expected text.');
  assert.doesNotMatch(JSON.stringify(persisted), /qa\.tester@example\.com|\[REDACTED\]/);
});

test('the password is referenced the same way', () => {
  const persisted = toPersistedEntry(
    entry({ toolCall: { name: 'fill', input: { locator: 'role=textbox[name="Note"]', value: 's3cretpass-9X' } } }),
    redactor,
    credentials,
  );

  assert.equal(persisted.toolCall!.input.value, '{{credential:password}}');
  assert.doesNotMatch(JSON.stringify(persisted), /s3cretpass-9X/);
});

test('secrets that are not login credentials are still redacted, not referenced', () => {
  const persisted = toPersistedEntry(
    entry({
      toolCall: { name: 'fill', input: { locator: 'role=textbox[name="Note"]', value: 'sk-provider-key-123' } },
    }),
    redactor,
    credentials,
  );

  assert.equal(persisted.toolCall!.input.value, '[REDACTED]');
});

test('entries without credentials in them, and without a tool call, pass through the ordinary redaction', () => {
  const plain = toPersistedEntry(
    entry({
      toolCall: { name: 'click', input: { locator: '#go' } },
      result: { url: 'https://app.test/', snapshot: '- button' },
    }),
    redactor,
    credentials,
  );
  assert.deepEqual(plain.toolCall, { name: 'click', input: { locator: '#go' } });

  const ending = toPersistedEntry(entry({ finalText: 'qa.tester@example.com finished' }), redactor, credentials);
  assert.equal(ending.finalText, '[REDACTED] finished');
});

test('no credentials configured means no references', () => {
  const persisted = toPersistedEntry(
    entry({ toolCall: { name: 'fill', input: { locator: '#a', value: 'qa.tester@example.com' } } }),
    new Redactor(),
    {},
  );
  assert.equal(persisted.toolCall!.input.value, 'qa.tester@example.com');
});

const REFERENCE = '%7B%7Bcredential:username%7D%7D';

test('an address keeps the login in it as a reference, also when the login is a word of the reference', () => {
  const persist = (address: string, username: string) =>
    toPersistedAddress(address, new Redactor([username]), { username });

  assert.equal(persist('https://app.test/shop/', 'marta'), 'https://app.test/shop/');
  assert.equal(persist('https://app.test/marta/', 'marta'), `https://app.test/${REFERENCE}/`);
  assert.equal(persist('https://app.test/user/', 'user'), `https://app.test/${REFERENCE}/`);
  for (const written of ['a%40b.test', 'a@b.test'])
    assert.equal(persist(`https://app.test/${written}/`, 'a@b.test'), `https://app.test/${REFERENCE}/`);
  const query = persist('https://app.test/?who=marta&token=abc', 'marta');
  assert.deepEqual(findCredentialReferences(query), ['username'], 'also when the query is written anew');
  assert.doesNotMatch(query, /marta|abc/);
});

test('text that only looks like a reference stays text, in what was typed, seen and opened', () => {
  const text = '{{credential:password}}';
  const persisted = toPersistedEntry(
    entry({
      toolCall: { name: 'fill', input: { locator: '#a', value: `${text} by ${credentials.username}` } },
      result: { url: 'https://app.test/', snapshot: `- text: "${text}"` },
    }),
    redactor,
    credentials,
  );
  assert.deepEqual(findCredentialReferences(JSON.stringify(persisted)), ['username']);
  assert.equal(
    restoreLiteralText(persisted.toolCall!.input.value as string),
    `${text} by {{credential:username}}`,
    'and is the same text again in a test',
  );

  const address = `https://app.test/${REFERENCE}/`;
  const opened = toPersistedAddress(address, redactor, credentials);
  assert.deepEqual(findCredentialReferences(opened), []);
  assert.equal(restoreLiteralText(opened), address);
});
