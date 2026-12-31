import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { OllamaProvider, ollamaBaseUrl } from '../../src/providers/ollama.js';
import { OUTPUT_LIMIT } from '../../src/providers/provider.js';

async function serve(handler: (body: Record<string, unknown>) => unknown, hang = false) {
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      requests.push(JSON.parse(raw) as Record<string, unknown>);
      if (hang) return;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(handler(requests.at(-1)!)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

test('OLLAMA_HOST is read the way Ollama reads it', () => {
  assert.equal(ollamaBaseUrl({}), 'http://localhost:11434');
  assert.equal(ollamaBaseUrl({ OLLAMA_HOST: '192.168.1.5:11434' }), 'http://192.168.1.5:11434');
  assert.equal(ollamaBaseUrl({ OLLAMA_HOST: 'https://ollama.example.test/' }), 'https://ollama.example.test');
  assert.equal(ollamaBaseUrl({ OLLAMA_HOST: '  ' }), 'http://localhost:11434');
});

test('the output budget is sent, and a turn cut off at it is reported as incomplete', async () => {
  const server = await serve(() => ({ message: { role: 'assistant', content: 'half a sent' }, done_reason: 'length' }));
  try {
    const provider = new OllamaProvider('m', server.url);
    const turn = await provider.start({ systemPrompt: 's', tools: [], initialInput: 'go', maxOutputTokens: 321 });
    assert.deepEqual(server.requests[0]!.options, { num_predict: 321 });
    assert.equal(turn.type === 'text' && turn.incompleteReason, OUTPUT_LIMIT);
  } finally {
    server.close();
  }
});

test('cancelling stops a request the server never answers', async () => {
  const server = await serve(() => ({}), true);
  try {
    const controller = new AbortController();
    const turn = new OllamaProvider('m', server.url).start({
      systemPrompt: 's',
      tools: [],
      initialInput: 'go',
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(new Error('cancelled by test')), 100);
    await assert.rejects(turn, /cancelled by test/);
  } finally {
    server.close();
  }
});

test('a server that is not running is named in the error, not reported as "fetch failed"', async () => {
  const closed = await serve(() => ({}));
  const url = closed.url;
  closed.close();
  await assert.rejects(
    new OllamaProvider('m', url).start({ systemPrompt: 's', tools: [], initialInput: 'go' }),
    (error: Error) => {
      assert.match(error.message, new RegExp(`Cannot reach Ollama at ${url.replace(/[.]/g, '\\.')}`));
      assert.match(error.message, /OLLAMA_HOST/);
      return true;
    },
  );
});
