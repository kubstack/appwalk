import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalFixtureUrl } from '../../src/response/fixture-url.js';
import { defaultRedactor } from '../../src/security/redaction.js';

const ORIGIN = 'http://app.test';

// A captured URL went through the redactor; the live request did not. Both must reduce to one form.
const URLS = [
  `${ORIGIN}/api/search?q=shoes`,
  `${ORIGIN}/api/search?q=a,b`,
  `${ORIGIN}/api/search?q=shoes&session=abc123`,
  `${ORIGIN}/api/search?q=a,b&token=xyz&page=2`,
  `${ORIGIN}/api/items?api_key=k&api_key=l`,
  `${ORIGIN}/cb?code=AAA&sig=BBB&key=CCC&auth=DDD&keyword=ok`,
  `${ORIGIN}/api/plain`,
];

test('a captured (redacted) URL and the live request URL reduce to the same key', () => {
  for (const url of URLS) {
    assert.equal(canonicalFixtureUrl(defaultRedactor.url(url)), canonicalFixtureUrl(url), url);
  }
});

test('the key blanks sensitive query values and keeps the others', () => {
  assert.equal(
    canonicalFixtureUrl(`${ORIGIN}/api/search?q=a,b&token=xyz#top`),
    `${ORIGIN}/api/search?q=a%2Cb&token=%5BREDACTED%5D`,
  );
});
