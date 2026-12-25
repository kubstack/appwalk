import assert from 'node:assert/strict';
import test from 'node:test';
import { storageStateSecrets } from '../../src/security/storage-state-secrets.js';
import { Redactor, REDACTED_VALUE } from '../../src/security/redaction.js';

const state = {
  cookies: [
    { name: 'sid', value: 'cookie-session-abcdef', domain: 'app.example', path: '/' },
    { name: 'lang', value: 'en', domain: 'app.example', path: '/' },
  ],
  origins: [
    {
      origin: 'https://app.example',
      localStorage: [
        { name: 'auth', value: '{"access_token":"jwt-like-0123456789","user":{"id":"u-1234567890"}}' },
        { name: 'dark', value: 'true' },
      ],
      indexedDB: [
        { name: 'db', stores: [{ name: 's', records: [{ key: 'k', value: { refresh: 'refresh-value-xyz123' } }] }] },
      ],
    },
  ],
};

test('the secrets of a session are its values, not its names, domains or flags', () => {
  const secrets = storageStateSecrets(state);
  for (const expected of ['cookie-session-abcdef', 'jwt-like-0123456789', 'u-1234567890', 'refresh-value-xyz123']) {
    assert.ok(secrets.includes(expected), `missing ${expected}`);
  }
  for (const notSecret of ['app.example', 'https://app.example', 'sid', 'auth', 'en', 'true', '/']) {
    assert.ok(!secrets.includes(notSecret), `should not include ${notSecret}`);
  }
});

test('a redactor that learned a session blanks it and leaves the address of the application alone', () => {
  const redactor = new Redactor();
  redactor.learn(storageStateSecrets(state));
  assert.equal(
    redactor.text('GET https://app.example/ failed with jwt-like-0123456789 for cookie-session-abcdef'),
    `GET https://app.example/ failed with ${REDACTED_VALUE} for ${REDACTED_VALUE}`,
  );
});

test('a state with nothing in it holds no secrets', () => {
  assert.deepEqual(storageStateSecrets({}), []);
  assert.deepEqual(storageStateSecrets({ cookies: [], origins: [] }), []);
});
