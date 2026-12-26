import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseToolCall, parseToolArguments } from '../../src/providers/function-calls.js';
import { AnthropicProvider } from '../../src/providers/anthropic.js';
import { GrokProvider } from '../../src/providers/grok.js';
import { OpenAIProvider } from '../../src/providers/openai.js';
import type { LlmProvider } from '../../src/providers/provider.js';
import { RateLimitCoordinator } from '../../src/providers/rate-limit.js';

test('arguments that are not a JSON object give an empty input, flagged, instead of throwing', () => {
  assert.deepEqual(parseToolArguments('{"locator":"#a"}'), { input: { locator: '#a' }, malformed: false });
  assert.deepEqual(parseToolArguments(undefined), { input: {}, malformed: false });
  for (const raw of ['{"locator":', 'not json', '[1,2]', '"text"', 'null']) {
    assert.deepEqual(parseToolArguments(raw), { input: {}, malformed: true }, raw);
  }
});

test('the first call is acted on and the ids of the others are owed an answer', () => {
  const chosen = chooseToolCall([
    { call_id: 'a', name: 'click', arguments: '{}' },
    { call_id: 'b', name: 'fill', arguments: '{}' },
    { call_id: 'c', name: 'fill' },
  ]);
  assert.equal(chosen?.toolCall.id, 'a');
  assert.deepEqual(chosen?.unanswered, ['b', 'c']);
  assert.equal(chooseToolCall([]), undefined);
});

// Both providers keep the conversation on the server, so a call it recorded and was not answered makes the next
// request fail with "No tool output found". The adapter has to answer the ones it does not run.
function response(output: unknown[]): Response {
  return new Response(JSON.stringify({ id: `resp-${Math.random()}`, status: 'completed', output }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
const call = (id: string, args = '{}') => ({ type: 'function_call', call_id: id, name: 'click', arguments: args });

for (const [name, make] of [
  ['OpenAI', () => new OpenAIProvider('test-key', 'm', undefined, new RateLimitCoordinator())],
  ['Grok', () => new GrokProvider('test-key', 'm', undefined, new RateLimitCoordinator())],
] as Array<[string, () => LlmProvider]>) {
  test(`${name}: a second call in one response is answered, and arguments that are not JSON do not end the run`, async () => {
    const originalFetch = globalThis.fetch;
    const bodies: Array<{ input: Array<Record<string, unknown>> }> = [];
    const answers = [
      () => response([call('first'), call('second')]),
      () => response([call('third', '{"locator":')]),
      () => response([{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }]),
    ];
    globalThis.fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as { input: Array<Record<string, unknown>> });
      return answers.shift()!();
    };
    try {
      const provider = make();
      const first = await provider.start({ systemPrompt: 's', tools: [], initialInput: 'go' });
      assert.equal(first.type === 'tool_call' && first.toolCall.id, 'first');
      const second = await provider.continue({ toolCallId: 'first', toolName: 'click', result: 'ok' });
      assert.equal(second.type === 'tool_call' && second.toolCall.id, 'third');
      assert.deepEqual(second.type === 'tool_call' && second.toolCall.input, {});
      await provider.continue({ toolCallId: 'third', toolName: 'click', result: 'ok' });

      const answered = bodies[1]!.input.map((item) => item.call_id);
      assert.deepEqual(answered, ['second', 'first'], 'the call that was not run is answered too');
      assert.deepEqual(
        bodies[2]!.input.map((item) => item.call_id),
        ['third'],
        'and is not answered twice',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test('a request with no tools does not say how tool calls are to be made', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return response([{ type: 'message', content: [{ type: 'output_text', text: '[]' }] }]);
  };
  try {
    for (const provider of [
      new OpenAIProvider('test-key', 'm', undefined, new RateLimitCoordinator()),
      new GrokProvider('test-key', 'm', undefined, new RateLimitCoordinator()),
    ]) {
      await provider.start({ systemPrompt: 's', tools: [], initialInput: 'plan' });
      await provider.start({
        systemPrompt: 's',
        tools: [{ name: 'click', description: 'd', inputSchema: { type: 'object' } }],
        initialInput: 'act',
      });
    }
    assert.deepEqual(
      bodies.map((body) => 'parallel_tool_calls' in body),
      [false, true, false, true],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Anthropic: a request with no tools names no tool choice either', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'm',
        content: [{ type: 'text', text: '[]' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const provider = new AnthropicProvider('test-key', 'm', undefined, new RateLimitCoordinator());
    await provider.start({ systemPrompt: 's', tools: [], initialInput: 'plan' });
    await provider.start({
      systemPrompt: 's',
      tools: [{ name: 'click', description: 'd', inputSchema: { type: 'object' } }],
      initialInput: 'act',
    });
    assert.deepEqual(
      bodies.map((body) => 'tool_choice' in body),
      [false, true],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
