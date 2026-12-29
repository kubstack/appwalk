import assert from 'node:assert/strict';
import test from 'node:test';
import { GeminiProvider, geminiRetryDelayMs } from '../../src/providers/gemini.js';
import { RateLimitCoordinator } from '../../src/providers/rate-limit.js';

type Request = { contents: Array<{ role: string; parts: Array<{ functionResponse?: Record<string, unknown> }> }> };

/** A provider whose client answers from a script, so the requests it sends can be read. */
function providerAnswering(answers: Array<Record<string, unknown>>): { provider: GeminiProvider; requests: Request[] } {
  const requests: Request[] = [];
  const provider = new GeminiProvider('test-key', 'test-model', undefined, new RateLimitCoordinator());
  (provider as unknown as { client: unknown }).client = {
    models: {
      generateContent: async (request: Request) => {
        requests.push(structuredClone({ contents: request.contents }));
        return answers.shift();
      },
    },
  };
  return { provider, requests };
}

const callAnswer = (call: Record<string, unknown>) => ({
  candidates: [{ content: { role: 'model', parts: [{ functionCall: call }] } }],
  functionCalls: [call],
});

test('the answer to a tool call carries the id the model gave the call, and none when it gave none', async () => {
  for (const [call, expected] of [
    [{ id: 'call-7', name: 'click', args: {} }, 'call-7'],
    [{ name: 'click', args: {} }, undefined],
  ] as const) {
    const { provider, requests } = providerAnswering([callAnswer(call), { candidates: [], text: 'done' }]);
    await provider.start({ systemPrompt: 's', tools: [], initialInput: 'go' });
    await provider.continue({ toolCallId: call.name, toolName: 'click', result: 'ok' });
    const response = requests[1]!.contents.at(-1)!.parts[0]!.functionResponse!;
    assert.equal(response.id, expected);
    assert.equal(response.name, 'click');
  }
});

test('the delay Gemini names in a 429 is the delay waited', () => {
  const body = JSON.stringify({
    error: { code: 429, details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' }] },
  });
  assert.equal(geminiRetryDelayMs(new Error(body)), 38_000);
  assert.equal(geminiRetryDelayMs(new Error('{"error":{"code":429}}')), undefined);
  assert.equal(geminiRetryDelayMs('not an error'), undefined);
});

test('a 429 that names its delay is retried after that delay, not after the fixed one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waits: number[] = [];
  const logger = {
    warn() {},
    debug(_event: string, _message: string, details?: { waitMs?: number }) {
      if (details?.waitMs !== undefined) waits.push(details.waitMs);
    },
  } as unknown as import('../../src/logging/logger.js').Logger;
  const provider = new GeminiProvider('test-key', 'test-model', logger, new RateLimitCoordinator());
  const rateLimited = Object.assign(new Error(JSON.stringify({ error: { details: [{ retryDelay: '12s' }] } })), {
    status: 429,
  });
  const answers: unknown[] = [rateLimited, { candidates: [], text: 'done' }];
  (provider as unknown as { client: unknown }).client = {
    models: {
      generateContent: async () => {
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
  const turn = provider.start({ systemPrompt: 's', tools: [], initialInput: 'go' });
  for (let step = 0; step < 6; step += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(5_000);
  }
  await turn;
  assert.deepEqual(waits, [13_000]);
});

test('an answer of the real SDK is read, asked of the API version that serves the "-latest" aliases', async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    urls.push(input instanceof Request ? input.url : String(input));
    return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] } }] });
  });
  const provider = new GeminiProvider('test-key', 'gemini-flash-latest', undefined, new RateLimitCoordinator());
  const turn = await provider.start({ systemPrompt: 'system', tools: [], initialInput: 'hello' });
  assert.deepEqual(turn, { type: 'text', text: 'done', incompleteReason: undefined });
  assert.equal(new URL(urls[0]!).pathname, '/v1beta/models/gemini-flash-latest:generateContent');
});
