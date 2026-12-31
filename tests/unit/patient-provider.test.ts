import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { AnthropicProvider } from '../../src/providers/anthropic.js';
import { GeminiProvider } from '../../src/providers/gemini.js';
import { GrokProvider } from '../../src/providers/grok.js';
import { OllamaProvider } from '../../src/providers/ollama.js';
import { OpenAIProvider } from '../../src/providers/openai.js';
import { PATIENT_MAX_OUTPUT_TOKENS, PatientProvider } from '../../src/providers/patient.js';
import { AGENT_MAX_OUTPUT_TOKENS, OUTPUT_LIMIT, type LlmProvider } from '../../src/providers/provider.js';
import { RateLimitCoordinator } from '../../src/providers/rate-limit.js';
import { requestTimeoutMs } from '../../src/providers/request-policy.js';

type Body = Record<string, unknown>;

/** What each provider sends: a call of `click`, and an answer that the limit cut off, in the middle of a call where the
 * provider then still returns the call. */
interface Wire {
  make: () => LlmProvider;
  call: () => Body;
  cutOff: () => Body;
  limitOf: (body: Body) => unknown;
  /** All of the request but its limit. */
  conversationOf: (body: Body) => unknown;
}

const usage = { input_tokens: 1, output_tokens: 1 };
let responses = 0;
const functionCall = (args: string) => ({ type: 'function_call', call_id: 'a', name: 'click', arguments: args });
const responsesApi: Omit<Wire, 'make'> = {
  call: () => ({ id: `resp-${++responses}`, status: 'completed', output: [functionCall('{}')] }),
  cutOff: () => ({
    id: `cut-${++responses}`,
    status: 'incomplete',
    incomplete_details: { reason: 'max_output_tokens' },
    output: [functionCall('{"locator":"#b')],
  }),
  limitOf: (body) => body.max_output_tokens,
  conversationOf: ({ input, previous_response_id }) => ({ input, previous_response_id }),
};
const limits = () => new RateLimitCoordinator();

const WIRES: Record<string, Wire> = {
  Anthropic: {
    make: () => new AnthropicProvider('k', 'm', undefined, limits()),
    call: () => ({
      content: [{ type: 'tool_use', id: 'a', name: 'click', input: {} }],
      usage,
      stop_reason: 'tool_use',
    }),
    cutOff: () => ({
      content: [{ type: 'tool_use', id: 'x', name: 'click', input: {} }],
      usage,
      stop_reason: 'max_tokens',
    }),
    limitOf: (body) => body.max_tokens,
    conversationOf: ({ messages }) => messages,
  },
  OpenAI: { make: () => new OpenAIProvider('k', 'm', undefined, limits()), ...responsesApi },
  Grok: { make: () => new GrokProvider('k', 'm', undefined, limits()), ...responsesApi },
  Gemini: {
    make: () => new GeminiProvider('k', 'm', undefined, limits()),
    call: () => ({
      candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'click', args: {} } }] } }],
    }),
    cutOff: () => ({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'MAX_TOKENS' }] }),
    limitOf: (body) => (body.generationConfig as Body).maxOutputTokens,
    conversationOf: ({ contents }) => contents,
  },
  Ollama: {
    make: () => new OllamaProvider('m', 'http://ollama.test'),
    call: () => ({
      message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'click', arguments: {} } }] },
    }),
    cutOff: () => ({ message: { role: 'assistant', content: 'Let me th' }, done_reason: 'length' }),
    limitOf: (body) => (body.options as Body).num_predict,
    conversationOf: ({ messages }) => messages,
  },
};

/** Answers the requests of a provider from a script and keeps what they said. */
function answering(t: TestContext, answers: Array<Body | number>): Body[] {
  const bodies: Body[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(input instanceof Request ? await input.text() : String(init?.body)) as Body);
    const answer = answers.shift()!;
    return typeof answer === 'number'
      ? Response.json({ error: { message: 'max_tokens is too large' } }, { status: answer })
      : Response.json(answer);
  });
  return bodies;
}

const start = { systemPrompt: 's', tools: [], initialInput: 'go' };
const result = { toolCallId: 'a', toolName: 'click', result: 'ok' };

for (const [name, { make, call, cutOff, limitOf, conversationOf }] of Object.entries(WIRES)) {
  test(`${name}: an answer cut off at the limit is asked for once more, as if it had never been given`, async (t) => {
    const bodies = answering(t, [cutOff(), call(), cutOff(), call(), call()]);
    const provider = new PatientProvider(make());
    assert.equal((await provider.start(start)).type, 'tool_call');
    assert.equal((await provider.continue(result)).type, 'tool_call');
    await provider.continue(result);

    const usual = AGENT_MAX_OUTPUT_TOKENS;
    assert.deepEqual(bodies.map(limitOf), [usual, PATIENT_MAX_OUTPUT_TOKENS, usual, PATIENT_MAX_OUTPUT_TOKENS, usual]);
    assert.deepEqual(conversationOf(bodies[1]!), conversationOf(bodies[0]!));
    assert.deepEqual(conversationOf(bodies[3]!), conversationOf(bodies[2]!));
    assert.doesNotMatch(
      JSON.stringify(bodies[4]),
      /Let me th|cut-\d/,
      'the conversation goes on from the whole answer',
    );
  });

  test(`${name}: an answer that does not fit the higher limit either says so`, async (t) => {
    const bodies = answering(t, [cutOff(), cutOff()]);
    const turn = await new PatientProvider(make()).start(start);
    assert.equal(turn.type === 'text' && turn.incompleteReason, OUTPUT_LIMIT);
    assert.equal(bodies.length, 2, 'it is asked only once more');
  });

  test(`${name}: a caller with a limit of its own is left with it`, async (t) => {
    const bodies = answering(t, [cutOff()]);
    const turn = await new PatientProvider(make()).start({ ...start, maxOutputTokens: 100 });
    assert.equal(turn.type === 'text' && turn.incompleteReason, OUTPUT_LIMIT);
    assert.deepEqual(bodies.map(limitOf), [100]);
  });
}

test('a model that does not allow the higher limit leaves the answer cut off, any other failure is told', async (t) => {
  const { make, cutOff } = WIRES.Anthropic!;
  answering(t, [cutOff(), 400, cutOff(), 401]);
  const turn = await new PatientProvider(make()).start(start);
  assert.equal(turn.type === 'text' && turn.incompleteReason, OUTPUT_LIMIT);
  await assert.rejects(new PatientProvider(make()).start(start), /401/);
});

test('a longer answer gets more time to be written', () => {
  assert.equal(requestTimeoutMs(100), 60_000);
  assert.equal(requestTimeoutMs(AGENT_MAX_OUTPUT_TOKENS), 60_000);
  assert.equal(requestTimeoutMs(PATIENT_MAX_OUTPUT_TOKENS), 240_000);
});
