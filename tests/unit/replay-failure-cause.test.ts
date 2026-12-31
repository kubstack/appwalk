import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyReplayFailure } from '../../src/execution/run-summaries.js';
import type { RuntimeErrorEntry } from '../../src/evidence/recorder.js';
import type { ReplayResult } from '../../src/verify/replay.js';

function result(overrides: Partial<ReplayResult> = {}): ReplayResult {
  return {
    reproduced: false,
    verificationPassed: false,
    start: { url: 'https://example.test/', snapshot: '- main' },
    finalUrl: 'https://example.test/products',
    steps: [],
    expectationsReproduced: true,
    sameResult: false,
    uncheckedRepeats: [],
    blockedRequests: [],
    finalSnapshot: '- main\n  - heading "Products"',
    pageFaults: [],
    finalPage: undefined as never,
    failedAt: { step: 3, action: 'click', error: 'locator not found' },
    ...overrides,
  };
}

const httpError = (status: number, extra: Partial<RuntimeErrorEntry> = {}): RuntimeErrorEntry => ({
  kind: 'http_error',
  message: `HTTP ${status} response`,
  status,
  url: 'https://example.test/api/x',
  ...extra,
});

test('a sign-in link in the page header does not make a failure an authentication failure', () => {
  const snapshot = '- banner\n  - link "Sign in"\n  - link "Log in"\n- main\n  - heading "Products"\n  - button "Buy"';
  assert.equal(classifyReplayFailure(result({ finalSnapshot: snapshot }), []), 'action');
});

test('a visible password field, a login address and an unauthorized response are authentication failures', () => {
  assert.equal(
    classifyReplayFailure(result({ finalSnapshot: '- textbox "Username"\n- textbox "Password"' }), []),
    'authentication',
  );
  assert.equal(classifyReplayFailure(result({ finalUrl: 'https://example.test/login?next=/' }), []), 'authentication');
  assert.equal(classifyReplayFailure(result(), [httpError(401)]), 'authentication');
});

test('a request the safety guard blocked is a safety failure, not a request failure', () => {
  const blocked = [httpError(0, { kind: 'request_failed', status: undefined, safetyRelated: true })];
  assert.equal(
    classifyReplayFailure(
      result({ blockedRequests: [{ method: 'POST', url: 'https://example.test/api/x', reason: 'method' }] }),
      blocked,
    ),
    'safety',
  );
  assert.equal(classifyReplayFailure(result(), blocked), 'action');
  assert.equal(
    classifyReplayFailure(
      result({ blockedRequests: [{ method: 'POST', url: 'https://example.test/api/x', reason: 'method' }] }),
      [httpError(500)],
    ),
    'safety',
  );
  assert.equal(classifyReplayFailure(result(), [httpError(500)]), 'request');
});
