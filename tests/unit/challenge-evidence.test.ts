import assert from 'node:assert/strict';
import test from 'node:test';
import { hasMinimumChallengeEvidence } from '../../src/cli/orchestrate.js';
import type { NetworkEntry, RuntimeErrorEntry } from '../../src/evidence/recorder.js';
import type { ExpectationObservation } from '../../src/types.js';

const check = (status: ExpectationObservation['status']): ExpectationObservation => ({
  expectationIndex: 1,
  status,
  assertion: 'containsText',
  locator: 'main',
  value: 'Order #1001',
  detail: '',
});

test('a flow with no expectation, no failed request, and no runtime error has no evidence', () => {
  assert.equal(hasMinimumChallengeEvidence([], [], []), false);
});

test('a flow with no expectation but only successful requests still has no evidence', () => {
  // Two bare navigates, both returning 200, and nothing else observed: such a flow confirms
  // nothing, because replaying a non-observation reproduces the same non-observation.
  const network: NetworkEntry[] = [
    { method: 'GET', url: 'https://example.test/orders', status: 200 },
    { method: 'GET', url: 'https://example.test/orders/1', status: 200 },
  ];
  assert.equal(hasMinimumChallengeEvidence([], network, []), false);
});

test('a check that held or failed counts as evidence on its own', () => {
  assert.equal(hasMinimumChallengeEvidence([check('met')], [], []), true);
  assert.equal(hasMinimumChallengeEvidence([check('violated')], [], []), true);
});

test('a check the agent could not decide is no evidence', () => {
  // "unknown" says no reliable signal was found; replaying it reproduces the same absence of a signal.
  assert.equal(hasMinimumChallengeEvidence([check('unknown')], [], []), false);
});

test('a failed (4xx/5xx) request counts as evidence on its own', () => {
  // A direct API call that got a real 401 is evidence.
  const network: NetworkEntry[] = [{ method: 'GET', url: 'https://example.test/api/admin/users', status: 401 }];
  assert.equal(hasMinimumChallengeEvidence([], network, []), true);
});

test('a successful (2xx/3xx) request alone does not count as evidence', () => {
  const network: NetworkEntry[] = [{ method: 'GET', url: 'https://example.test/api/orders', status: 200 }];
  assert.equal(hasMinimumChallengeEvidence([], network, []), false);
});

test('a recorded runtime error counts as evidence on its own', () => {
  const runtimeErrors: RuntimeErrorEntry[] = [
    { kind: 'request_failed', message: 'net::ERR_CONNECTION_RESET', url: 'https://example.test/api/orders' },
  ];
  assert.equal(hasMinimumChallengeEvidence([], [], runtimeErrors), true);
});

test('navigation noise and errors caused by the safety guard are not evidence', () => {
  const noise: RuntimeErrorEntry[] = [
    { kind: 'request_failed', message: 'net::ERR_ABORTED', url: 'https://example.test/a', lifecycle: true },
    { kind: 'request_failed', message: 'blocked', url: 'https://example.test/api/orders', safetyRelated: true },
  ];
  assert.equal(hasMinimumChallengeEvidence([], [], noise), false);
});

test('a failure Appwalk staged is no evidence about the application', () => {
  const network: NetworkEntry[] = [
    { method: 'GET', url: 'https://example.test/api/orders', status: 503, simulated: true },
  ];
  const runtimeErrors: RuntimeErrorEntry[] = [
    { kind: 'request_failed', message: 'net::ERR_TIMED_OUT', url: 'https://example.test/api/orders', simulated: true },
  ];
  assert.equal(hasMinimumChallengeEvidence([], network, runtimeErrors), false);
});
