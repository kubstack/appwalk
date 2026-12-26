import assert from 'node:assert/strict';
import test from 'node:test';
import { pageRequestsNote } from '../../src/agent/page-requests.js';

// The agent sees the page, not the network; the calls a page's own scripts made are where its API lives, on
// this origin or another one.

const call = (url: string, status = 200, method = 'GET') => ({ method, url, status, fromScript: true });

test("lists the calls the page's scripts made, with their method, full address and status", () => {
  const note = pageRequestsNote([
    { method: 'GET', url: 'https://shop.test/orders', status: 200 },
    { method: 'GET', url: 'https://shop.test/logo.png', status: 200 },
    call('https://api.shop.test/v1/orders', 200),
    call('https://shop.test/api/session', 401),
  ]);
  assert.ok(note);
  assert.match(note, /GET https:\/\/api\.shop\.test\/v1\/orders → 200/);
  assert.match(note, /GET https:\/\/shop\.test\/api\/session → 401/);
  assert.doesNotMatch(note, /logo\.png/);
  assert.doesNotMatch(note, /shop\.test\/orders →/, 'the navigation itself is not a script call');
});

test('nothing to say when no script made a call', () => {
  assert.equal(pageRequestsNote([{ method: 'GET', url: 'https://shop.test/', status: 200 }]), undefined);
  assert.equal(pageRequestsNote([]), undefined);
});

test('a repeated call is listed once with its count, an infrastructure beacon not at all, and a long list is cut', () => {
  const note = pageRequestsNote([
    call('https://shop.test/api/poll'),
    call('https://shop.test/api/poll'),
    call('https://shop.test/cdn-cgi/rum', 204, 'POST'),
    ...Array.from({ length: 12 }, (_, index) => call(`https://shop.test/api/item/${index}`)),
  ])!;
  assert.match(note, /GET https:\/\/shop\.test\/api\/poll → 200 \(2×\)/);
  assert.doesNotMatch(note, /cdn-cgi/);
  assert.match(note, /and 5 more/);
});
