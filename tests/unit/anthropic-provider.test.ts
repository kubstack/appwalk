import assert from 'node:assert/strict';
import test from 'node:test';
import { AnthropicProvider } from '../../src/providers/anthropic.js';
import { RateLimitCoordinator } from '../../src/providers/rate-limit.js';

type Block = { type: string; id?: string; name?: string; tool_use_id?: string; text?: string };
type Request = {
  messages: Array<{ role: string; content: Block[] | string }>;
  tool_choice?: unknown;
};

const usage = { input_tokens: 1, output_tokens: 1 };
const toolUse = (id: string, name: string): Block => ({ type: 'tool_use', id, name });

/** A provider whose client answers from a script, so the requests it sends can be read. */
function providerAnswering(content: Block[][]): { provider: AnthropicProvider; requests: Request[] } {
  const requests: Request[] = [];
  const provider = new AnthropicProvider('test-key', 'test-model', undefined, new RateLimitCoordinator());
  (provider as unknown as { client: unknown }).client = {
    messages: {
      create: (request: Request) => {
        requests.push(structuredClone(request));
        const answer = { content: content.shift(), usage, stop_reason: 'end_turn' };
        return { withResponse: async () => ({ data: answer, response: { headers: new Headers() } }) };
      },
    },
  };
  return { provider, requests };
}

const tool = { name: 'click', description: 'Click', inputSchema: { type: 'object' as const, properties: {} } };

test('when the model makes several tool calls, only the first is kept so every call in the history has an answer', async () => {
  const { provider, requests } = providerAnswering([
    [{ type: 'text', text: 'two things' }, toolUse('a', 'click'), toolUse('b', 'fill')],
    [{ type: 'text', text: 'done' }],
  ]);

  const turn = await provider.start({ systemPrompt: 's', tools: [tool], initialInput: 'go' });
  assert.equal(turn.type, 'tool_call');
  assert.equal(turn.type === 'tool_call' && turn.toolCall.id, 'a');
  await provider.continue({ toolCallId: 'a', toolName: 'click', result: 'ok' });

  const [assistant, answer] = requests[1]!.messages.slice(-2);
  const calls = (assistant!.content as Block[]).filter((block) => block.type === 'tool_use');
  assert.deepEqual(
    calls.map((call) => call.id),
    ['a'],
    'the second call was never run, so it must not stay in the history without an answer',
  );
  assert.equal((assistant!.content as Block[]).filter((block) => block.type === 'text').length, 1, 'the text stays');
  assert.equal((answer!.content as Block[])[0]!.tool_use_id, 'a');
});

test('a choice between tools is named only when there are tools to choose from', async () => {
  const withTools = providerAnswering([[{ type: 'text', text: 'done' }]]);
  await withTools.provider.start({ systemPrompt: 's', tools: [tool], initialInput: 'go' });
  assert.deepEqual(withTools.requests[0]!.tool_choice, { type: 'auto', disable_parallel_tool_use: true });

  const withoutTools = providerAnswering([[{ type: 'text', text: 'done' }]]);
  await withoutTools.provider.start({ systemPrompt: 's', tools: [], initialInput: 'go' });
  assert.equal('tool_choice' in withoutTools.requests[0]!, false);
});
