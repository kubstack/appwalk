import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeRegExp } from '../../src/regexp.js';
import {
  credentialReference,
  findCredentialReferences,
  referenceCredentials,
  resolveCredentialReferences,
  restoreLiteralText,
} from '../../src/security/credential-references.js';

const credentials = { username: 'qa.tester@example.com', password: 's3cretpass-9X' };

test('replaces the login username and password inside strings, anywhere in nested data', () => {
  const input = {
    locator: 'role=textbox[name="Email"]',
    value: 'Signed in as qa.tester@example.com',
    nested: [{ text: 'pw=s3cretpass-9X' }, 'no secret here', 42, null, true],
  };

  assert.deepEqual(referenceCredentials(input, credentials), {
    locator: 'role=textbox[name="Email"]',
    value: 'Signed in as {{credential:username}}',
    nested: [{ text: 'pw={{credential:password}}' }, 'no secret here', 42, null, true],
  });
});

test('does not mutate its input', () => {
  const input = { value: 'qa.tester@example.com' };
  referenceCredentials(input, credentials);
  assert.equal(input.value, 'qa.tester@example.com');
});

test('prefers the longer value when one credential contains the other, and never rewrites inside a reference', () => {
  // The password contains the username; the username itself contains "name", a substring of the reference text.
  const overlapping = { username: 'name', password: 'name-and-more' };
  assert.equal(
    referenceCredentials('x name-and-more y name z', overlapping),
    'x {{credential:password}} y {{credential:username}} z',
  );
});

test('ignores credentials that are missing or too short to be told apart from ordinary text', () => {
  assert.equal(referenceCredentials('ab and abc', { username: 'ab', password: undefined }), 'ab and abc');
  assert.equal(referenceCredentials('abc', {}), 'abc');
  assert.equal(referenceCredentials('x', { username: '', password: '' }), 'x');
});

test('finds references in both the plain and the percent-encoded form a URL redactor leaves behind', () => {
  assert.deepEqual(findCredentialReferences('/profile/{{credential:username}}'), ['username']);
  assert.deepEqual(findCredentialReferences('/profile/%7B%7Bcredential:username%7D%7D'), ['username']);
  assert.deepEqual(
    findCredentialReferences('{{credential:password}} and {{credential:username}} and {{credential:password}}').sort(),
    ['password', 'username'],
  );
  assert.deepEqual(findCredentialReferences('nothing {{credential:other}} here'), []);
});

test('the reference text is stable, since evidence written today must be readable by a later generate', () => {
  assert.equal(credentialReference('username'), '{{credential:username}}');
  assert.equal(credentialReference('password'), '{{credential:password}}');
});

test('text that looks like a reference is marked, in any spelling a reference is read in, and restored', () => {
  for (const text of ['{{credential:password}}', '{{Credential%3AUSERNAME}}', '%7b%7bcredential:password%7d%7D']) {
    const once = referenceCredentials(text, credentials);
    const twice = referenceCredentials(once, credentials);
    assert.deepEqual(findCredentialReferences(once + twice), [], text);
    assert.equal(restoreLiteralText(once), text);
    assert.equal(restoreLiteralText(twice), once, 'text that was marked in the page itself comes back too');
    assert.equal(restoreLiteralText(escapeRegExp(once)), escapeRegExp(text), 'also inside a regular expression');
  }
});

test('a reference is put back as its value, in both forms, and stays where there is none', () => {
  const valueOf = (kind: string) => (kind === 'username' ? 'qa.tester@example.com' : undefined);
  assert.equal(resolveCredentialReferences('as {{credential:username}}', valueOf), 'as qa.tester@example.com');
  assert.equal(
    resolveCredentialReferences('/u/%7B%7Bcredential:username%7D%7D', valueOf),
    `/u/${encodeURIComponent('qa.tester@example.com')}`,
  );
  assert.equal(resolveCredentialReferences('{{credential:password}}', valueOf), '{{credential:password}}');
});
