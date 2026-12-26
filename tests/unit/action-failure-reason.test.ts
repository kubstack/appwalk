import assert from 'node:assert/strict';
import test from 'node:test';
import { actionFailureReason } from '../../src/agent/loop-helpers.js';

const CALL_LOG_WITH_KEEP_ALIVE =
  'Call log:\n  - → GET https://app.test/export.zip\n  - ← 200 OK\n    - connection: keep-alive\n    - keep-alive: timeout=5\n';

test('a failure is named by its message, not by the words in the request headers of its call log', () => {
  assert.equal(
    actionFailureReason(`apiRequestContext.fetch: aborted\n${CALL_LOG_WITH_KEEP_ALIVE}`),
    'apiRequestContext.fetch: aborted',
  );
});

test('a timed-out action says its target did not become available in time', () => {
  assert.equal(
    actionFailureReason("locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting for locator('#save')\n"),
    'the target did not become available in time',
  );
});

test('an action whose target was covered says so, whichever way the call log words it', () => {
  for (const line of [
    '<div class="overlay"></div> intercepts pointer events',
    '<div class="overlay"></div> from <div class="modal"></div> subtree receives pointer events',
  ]) {
    assert.equal(
      actionFailureReason(`locator.click: Timeout 5000ms exceeded.\nCall log:\n  - ${line}\n`),
      'another element blocked the interaction',
    );
  }
});

test('an ambiguous locator says it matched more than one element', () => {
  assert.equal(
    actionFailureReason("locator.click: Error: strict mode violation: locator('button') resolved to 2 elements"),
    'the locator matched more than one element',
  );
});
