import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { OllamaProvider } from '../../src/providers/ollama.js';

// Every provider has to stop waiting for its model when the execution is cancelled; Ollama's request used to carry
// no signal at all.
/** How a promise ends, with a request that is never abandoned reported as hung instead of freezing the test. */
async function outcome(promise: Promise<unknown>): Promise<'resolved' | 'rejected' | 'hung'> {
  const hung = new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 3000).unref());
  return Promise.race([
    promise.then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    ),
    hung,
  ]);
}

test('an Ollama request is abandoned when the execution is cancelled', async () => {
  let asked!: () => void;
  const requested = new Promise<void>((resolve) => (asked = resolve));
  const server = createServer(() => asked());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const provider = new OllamaProvider('m', `http://127.0.0.1:${port}`);
    const controller = new AbortController();
    const turn = provider.start({ systemPrompt: 's', tools: [], initialInput: 'i', signal: controller.signal });
    await requested;
    controller.abort(new Error('Execution cancelled by signal.'));
    assert.equal(await outcome(turn), 'rejected');

    const next = new AbortController();
    const second = provider.continue({ toolCallId: '1', toolName: 'click', result: 'r' }, { signal: next.signal });
    await new Promise((resolve) => setTimeout(resolve, 50));
    next.abort(new Error('Execution cancelled by signal.'));
    assert.equal(await outcome(second), 'rejected');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
