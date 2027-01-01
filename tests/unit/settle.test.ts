import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { Page, Request } from 'playwright';
import { FILL_SETTLE_MS, SETTLE_MS, settle } from '../../src/browser/settle.js';

/** A page whose fixed wait is over at once, so that only what `settle` waits on top of it takes time. */
function pageWithoutFixedWait() {
  const context = new EventEmitter();
  const page = { context: () => context, waitForTimeout: async () => undefined } as unknown as Page;
  const ask = () => {
    const request = { resourceType: () => 'fetch', url: () => 'https://app.test/search' } as unknown as Request;
    context.emit('request', request);
    context.emit('requestfinished', request);
  };
  return { page, ask };
}

async function durationOf(run: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

const EXTRA_MS = FILL_SETTLE_MS - SETTLE_MS;

test('only a change with a longer reaction time waits longer on a page that asks for nothing', async () => {
  const { page } = pageWithoutFixedWait();
  const usual = await durationOf(() => settle(page, async () => undefined));
  const longer = await durationOf(() => settle(page, async () => undefined, FILL_SETTLE_MS));
  assert.ok(usual < EXTRA_MS, `a usual change took ${usual} ms`);
  // A timer may fire a little early.
  assert.ok(longer >= EXTRA_MS - 5, `a change with a longer reaction time took ${longer} ms`);
});

test('a request ends the longer wait', async () => {
  const { page, ask } = pageWithoutFixedWait();
  const duration = await durationOf(() => settle(page, async () => ask(), FILL_SETTLE_MS));
  assert.ok(duration < EXTRA_MS, `took ${duration} ms`);
});
