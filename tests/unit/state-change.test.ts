import assert from 'node:assert/strict';
import test from 'node:test';
import type { NetworkEntry } from '../../src/evidence/recorder.js';
import { flowOrigins, hasSuccessfulStateChange, isFlowRequest } from '../../src/agent/state-change.js';

const origins = flowOrigins('https://app.test/cart', 'https://app.test/done');
const entry = (method: string, url: string, status?: number): NetworkEntry => ({ method, url, status });

test('flow origins are where the flow started and where it ended', () => {
  assert.deepEqual([...flowOrigins('https://app.test/a', 'https://login.test/b')].sort(), [
    'https://app.test',
    'https://login.test',
  ]);
  assert.deepEqual([...flowOrigins('not a url', 'https://app.test/x')], ['https://app.test']);
});

test('only the application makes a flow request, not a third party or the browser and host', () => {
  assert.equal(isFlowRequest('https://app.test/api/order', origins), true);
  for (const url of [
    'https://ga.example/collect',
    'https://app.test/favicon.ico',
    'https://app.test/cdn-cgi/rum',
    'not a url',
  ]) {
    assert.equal(isFlowRequest(url, origins), false, url);
  }
});

test('a state change is a write of the application that went through, with or without a redirect', () => {
  for (const [method, status] of [
    ['POST', 200],
    ['PUT', 204],
    ['PATCH', 201],
    ['DELETE', 200],
    ['POST', 302],
  ] as const) {
    assert.equal(
      hasSuccessfulStateChange([entry(method, 'https://app.test/api/x', status)], origins),
      true,
      `${method} ${status}`,
    );
  }
  for (const network of [
    [entry('GET', 'https://app.test/api/x', 200)],
    [entry('POST', 'https://app.test/api/x', 400)],
    [entry('POST', 'https://app.test/api/x', 500)],
    [entry('POST', 'https://app.test/api/x')],
    [entry('POST', 'https://ga.example/collect', 200)],
    [entry('POST', 'https://app.test/cdn-cgi/rum', 204)],
  ]) {
    assert.equal(hasSuccessfulStateChange(network, origins), false, JSON.stringify(network));
  }
});
