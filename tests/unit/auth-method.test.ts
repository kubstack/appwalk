import assert from 'node:assert/strict';
import test from 'node:test';
import { ignoredCredentialsNotice, resolveAuthMethod } from '../../src/auth-method.js';

test('a stored session beats credentials, credentials need both halves, otherwise anonymous', () => {
  assert.equal(resolveAuthMethod({ storageState: 's.json', email: 'a', password: 'b' }), 'storageState');
  assert.equal(resolveAuthMethod({ storageState: 's.json' }), 'storageState');
  assert.equal(resolveAuthMethod({ email: 'a', password: 'b' }), 'credentials');
  assert.equal(resolveAuthMethod({ email: 'a' }), 'anonymous');
  assert.equal(resolveAuthMethod({ password: 'b' }), 'anonymous');
  assert.equal(resolveAuthMethod({}), 'anonymous');
});

test('tells the user only when supplied credentials will actually be ignored', () => {
  assert.match(
    ignoredCredentialsNotice({ storageState: 's.json', email: 'a', password: 'b' }) ?? '',
    /credentials are ignored/,
  );
  assert.match(ignoredCredentialsNotice({ storageState: 's.json', email: 'a' }) ?? '', /credentials are ignored/);
  assert.equal(ignoredCredentialsNotice({ storageState: 's.json' }), undefined);
  assert.equal(ignoredCredentialsNotice({ email: 'a', password: 'b' }), undefined);
  assert.equal(ignoredCredentialsNotice({}), undefined);
});
