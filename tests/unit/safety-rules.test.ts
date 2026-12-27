import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSafetyRequest } from '../../src/safety/guard.js';

const blocks = (pattern: string, url: string): boolean =>
  evaluateSafetyRequest('GET', url, { allowDestructive: false, config: { block: [pattern] } }).blocked;

test('a rule without a query covers the address whatever query or fragment it carries', () => {
  assert.equal(blocks('https://app.test/**/logout', 'https://app.test/account/logout'), true);
  assert.equal(blocks('https://app.test/**/logout', 'https://app.test/account/logout?next=/'), true);
  assert.equal(blocks('https://app.test/logout', 'https://app.test/logout?a=1&b=2#top'), true);
  assert.equal(blocks('https://app.test/logout', 'https://app.test/logout-all'), false);
  assert.equal(blocks('https://app.test/logout', 'https://app.test/other?x=/logout'), false);
});

test('a rule with a question mark means that character, and is compared with the query too', () => {
  assert.equal(blocks('https://app.test/delete?id=*', 'https://app.test/delete?id=5'), true);
  assert.equal(blocks('https://app.test/**/delete?id=*', 'https://app.test/items/delete?id=5'), true);
  assert.equal(blocks('https://app.test/delete?id=*', 'https://app.test/delete?name=5'), false);
  assert.equal(blocks('https://app.test/delete?id=*', 'https://app.test/delete'), false);
  // The question mark is not a quantifier: it does not make the character before it optional.
  assert.equal(blocks('https://app.test/delete?id=*', 'https://app.test/deleid=5'), false);
  assert.equal(blocks('https://app.test/delete?id=*', 'https://app.test/deletid=5'), false);
});

// A rule written for a whole address with its query, as rules were before a bare path could match, still holds.
test('a rule that names text of the query without a question mark is compared with the query too', () => {
  assert.equal(blocks('**action=delete**', 'https://app.test/api/items?action=delete'), true);
  assert.equal(blocks('https://app.test/**logout**', 'https://app.test/auth?op=logout'), true);
  assert.equal(blocks('**action=delete**', 'https://app.test/api/items?action=view#action=delete'), false);
});

test('an allow rule follows the same matching, so it lets the address through whatever its query', () => {
  const options = { allowDestructive: false, config: { allow: ['https://app.test/api/search'] } };
  assert.equal(evaluateSafetyRequest('POST', 'https://app.test/api/search?q=shoes', options).blocked, false);
  assert.equal(evaluateSafetyRequest('POST', 'https://app.test/api/searches', options).blocked, true);
});

test('an address that cannot be parsed is compared as written', () => {
  assert.equal(blocks('not-a-url**', 'not-a-url/with?query'), true);
});

test('leave to change everything can be held to some origins', () => {
  const options = { allowDestructive: true, writableOrigins: new Set(['https://shop.test']) };
  assert.equal(evaluateSafetyRequest('POST', 'https://shop.test/orders', options).blocked, false);
  assert.equal(evaluateSafetyRequest('POST', 'https://pay.test/charge', options).blocked, true);
  assert.equal(evaluateSafetyRequest('GET', 'https://pay.test/', options).blocked, false);
});
