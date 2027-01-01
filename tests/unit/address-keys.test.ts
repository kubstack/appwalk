import assert from 'node:assert/strict';
import test from 'node:test';
import { addressKeysOf, addressKeyVariable, referenceAddressKeys } from '../../src/security/address-keys.js';
import { findCredentialReferences, referenceCredentials } from '../../src/security/credential-references.js';
import { ENCODED_REDACTED_VALUE, Redactor } from '../../src/security/redaction.js';

const SHOP = 'https://shop.test';

test('a key in an address is recognized by the name of its parameter, in the query and in the fragment', () => {
  assert.deepEqual(addressKeysOf([`${SHOP}/?access=kolo-7f3a&lang=cs`]), { access: 'kolo-7f3a' });
  assert.deepEqual(addressKeysOf([`${SHOP}/?x-vercel-protection-bypass=a%2Bb+c`]), {
    'x-vercel-protection-bypass': 'a+b c',
  });
  assert.deepEqual(addressKeysOf([`${SHOP}/#token=abcd`]), { token: 'abcd' });
  assert.deepEqual(addressKeysOf([`${SHOP}/#/orders?invite=abcd`]), { invite: 'abcd' });
});

test('what is no key stays in the address', () => {
  for (const query of ['page=2&q=shoes', 'share=true', 'passenger=anna', 'access=', 'token=[REDACTED]']) {
    assert.deepEqual(addressKeysOf([`${SHOP}/?${query}`, undefined]), {}, query);
  }
});

test('only the key is replaced, and only where it has that name and value', () => {
  const keys = addressKeysOf([`${SHOP}/?access=kolo-7f3a`]);
  const referenced = referenceAddressKeys(`${SHOP}/a%20b?q=x+y&access=kolo-7f3a#top`, keys);
  assert.equal(referenced, `${SHOP}/a%20b?q=x+y&access=%7B%7Bcredential:address.access%7D%7D#top`);
  assert.deepEqual(findCredentialReferences(referenced), ['address.access']);
  for (const other of [`${SHOP}/?access=public`, `${SHOP}/kolo-7f3a`]) {
    assert.equal(referenceAddressKeys(other, keys), other);
  }
});

test('the redactor blanks a key in every address and leaves the same word elsewhere', () => {
  const redactor = new Redactor();
  redactor.learnAddressKeys({ access: 'products' });
  assert.equal(redactor.url(`${SHOP}/?access=products&p=1`), `${SHOP}/?access=${ENCODED_REDACTED_VALUE}&p=1`);
  assert.equal(
    redactor.text(`Our products: ${SHOP}/?access=products`),
    `Our products: ${SHOP}/?access=${ENCODED_REDACTED_VALUE}`,
  );
  assert.equal(redactor.url(`${SHOP}/?access=public`), `${SHOP}/?access=public`);
});

test('the redactor keeps a reference, also under a name it blanks', () => {
  const redactor = new Redactor();
  for (const before of ['?', '#']) {
    const address = referenceAddressKeys(`${SHOP}/${before}token=kolo-7f3a`, { token: 'kolo-7f3a' });
    const { url } = redactor.redact({ url: address }) as { url: string };
    assert.deepEqual(findCredentialReferences(url), ['address.token']);
    assert.doesNotMatch(url, /REDACTED/);
  }
  assert.doesNotMatch(redactor.url(`${SHOP}/#token=other`), /other/);
});

test('a text of the page that looks like a reference to a key refers to nothing', () => {
  assert.deepEqual(findCredentialReferences(referenceCredentials('{{credential:address.access}}', {})), []);
});

test('the environment variable of a key has a name a shell accepts', () => {
  assert.equal(addressKeyVariable('x-vercel-protection-bypass'), 'APPWALK_ADDRESS_X_VERCEL_PROTECTION_BYPASS');
});
