import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Logger } from '../../src/logging/logger.js';
import {
  providerHttpError,
  ProviderRequestError,
  withHostedProviderRequest,
} from '../../src/providers/request-policy.js';
import { rateLimitRetryDelayMs } from '../../src/providers/rate-limit.js';

const base = { provider: 'TestProvider', model: 'test-model', requestIndex: 1, retryDelayMs: () => 0 };

async function attemptsUntil(failure: () => unknown): Promise<number> {
  let attempts = 0;
  await withHostedProviderRequest(async () => {
    attempts += 1;
    if (attempts === 1) throw failure();
    return 'ok';
  }, base).catch(() => undefined);
  return attempts;
}

test('an overloaded response (529) is retried, a rejected request (400) is not', async () => {
  assert.equal(await attemptsUntil(() => providerHttpError('TestProvider', 'm', 1, 529, 'overloaded')), 2);
  assert.equal(await attemptsUntil(() => providerHttpError('TestProvider', 'm', 1, 400, 'bad request')), 1);
});

test('the status decides before the wording: a 4xx whose message mentions a connection is not retried', async () => {
  const error = Object.assign(new Error('invalid connection parameter'), { status: 400 });
  assert.equal(await attemptsUntil(() => error), 1);
});

test('only a network TypeError is retried, not a bug in the program', async () => {
  assert.equal(await attemptsUntil(() => new TypeError('fetch failed')), 2);
  assert.equal(await attemptsUntil(() => new TypeError("Cannot read properties of undefined (reading 'x')")), 1);
});

test('the final message names the provider once and keeps the status, with a long body cut short', async () => {
  const body = `{"error":"${'x'.repeat(2000)}"}`;
  const failure = await withHostedProviderRequest(async () => {
    throw providerHttpError('Grok', 'm', 1, 400, body);
  }, base).catch((error: unknown) => error as Error);
  assert.ok(failure instanceof ProviderRequestError);
  assert.equal(failure.message.match(/request failed/g)?.length, 1, failure.message);
  assert.match(failure.message, /^TestProvider request failed after 1 attempt: HTTP 400 /);
  assert.ok(failure.message.length < 500, `${failure.message.length} characters`);
});

test('the timeout in the message is the one the attempt really had', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const request = withHostedProviderRequest(
    (signal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    { ...base, retryDelayMs: undefined },
  );
  const outcome = request.catch((error: unknown) => error as Error);
  // Two attempts of 60 s and the waits between them leave the third less than 60 s of the 180 s in all.
  for (let step = 0; step < 200; step += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1_000);
  }
  const failure = await outcome;
  const seconds = Number(/timed out after (\d+)ms/.exec(failure.message)?.[1]);
  assert.ok(seconds > 0 && seconds < 60_000, failure.message);
});

test('the default backoff is spread, so concurrent personas do not retry in step', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waits: number[] = [];
  const logger = {
    warn() {},
    debug(_event: string, _message: string, details?: { waitMs?: number }) {
      if (details?.waitMs !== undefined) waits.push(details.waitMs);
    },
  } as unknown as Logger;
  for (const random of [0, 0.999]) {
    mock.method(Math, 'random', () => random);
    let attempts = 0;
    const request = withHostedProviderRequest(
      async () => {
        attempts += 1;
        if (attempts === 1) throw providerHttpError('TestProvider', 'm', 1, 503, '');
        return 'ok';
      },
      { ...base, retryDelayMs: undefined, logger },
    );
    for (let step = 0; step < 4; step += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      t.mock.timers.tick(1_000);
    }
    await request;
    mock.restoreAll();
  }
  assert.equal(waits.length, 2);
  assert.ok(waits[0]! < waits[1]!, `${waits}`);
  assert.ok(waits[0]! >= 500 && waits[1]! <= 1_000, `${waits}`);
});

test('the delay a provider names is the delay waited: retry-after-ms, then retry-after, then the reset headers', () => {
  const headers = (init: Record<string, string>) => new Headers(init);
  assert.equal(rateLimitRetryDelayMs(headers({ 'retry-after-ms': '1500' })), 1500);
  assert.equal(rateLimitRetryDelayMs(headers({ 'retry-after': '2' })), 2000);
  const inTenSeconds = new Date(Date.now() + 10_000).toUTCString();
  const fromDate = rateLimitRetryDelayMs(headers({ 'retry-after': inTenSeconds }));
  assert.ok(fromDate >= 8_000 && fromDate <= 10_000, String(fromDate));
  assert.equal(
    rateLimitRetryDelayMs(headers({ 'retry-after': '1', 'anthropic-ratelimit-tokens-reset': '30s' })),
    1000,
    'an explicit delay outranks a reset time',
  );
  assert.equal(rateLimitRetryDelayMs(headers({ 'retry-after': '3600' })), 60_000, 'capped');
  const outputReset = rateLimitRetryDelayMs(headers({ 'anthropic-ratelimit-output-tokens-reset': '20s' }));
  assert.ok(outputReset >= 20_000 && outputReset <= 24_000, String(outputReset));
  assert.equal(rateLimitRetryDelayMs(headers({})), 5_000, 'no hint at all');
});
