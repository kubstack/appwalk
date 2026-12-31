import type { LlmProvider, ProviderCallOptions, ProviderTurn, ToolDefinition, ToolResult } from './provider.js';
import { AGENT_MAX_OUTPUT_TOKENS, OUTPUT_LIMIT } from './provider.js';
import { Logger } from '../logging/logger.js';

const DEFAULT_BASE_URL = 'http://localhost:11434';
/** A local model on modest hardware can take minutes for one turn; a hung server must still end the run. */
export const OLLAMA_REQUEST_TIMEOUT_MS = 300_000;

/** Where Ollama listens: `OLLAMA_HOST` as the Ollama tools themselves read it (a scheme is optional), else the default. */
export function ollamaBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const host = env.OLLAMA_HOST?.trim();
  if (!host) return DEFAULT_BASE_URL;
  return /^[a-z][a-z\d+.-]*:\/\//i.test(host) ? host.replace(/\/+$/, '') : `http://${host}`;
}

interface OllamaToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
  images?: string[];
}

interface OllamaChatResponse {
  message: OllamaMessage;
  prompt_eval_count?: number;
  eval_count?: number;
  /** `length` when the model stopped at the output limit rather than because it was done. */
  done_reason?: string;
}

function toOllamaTools(tools: ToolDefinition[]) {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

export class OllamaProvider implements LlmProvider {
  private readonly baseUrl: string;
  private readonly model: string;
  private tools: ToolDefinition[] = [];
  private messages: OllamaMessage[] = [];
  private nextCallId = 0;
  private requestIndex = 0;
  private readonly logger: Logger;

  constructor(model: string, baseUrl: string = ollamaBaseUrl(), logger = new Logger('quiet')) {
    this.model = model;
    this.baseUrl = baseUrl;
    this.logger = logger;
  }

  async start(params: {
    systemPrompt: string;
    tools: ToolDefinition[];
    initialInput: string;
    screenshot?: string;
    maxOutputTokens?: number;
    signal?: AbortSignal;
  }): Promise<ProviderTurn> {
    this.tools = params.tools;
    const messages: OllamaMessage[] = [
      { role: 'system', content: params.systemPrompt },
      {
        role: 'user',
        content: params.initialInput,
        images: params.screenshot ? [params.screenshot] : undefined,
      },
    ];
    return this.send(messages, params);
  }

  async continue(toolResult: ToolResult, options?: ProviderCallOptions): Promise<ProviderTurn> {
    // Ollama matches tool results by name, not by an id — there is no tool_call_id concept.
    // Screenshot support depends entirely on the loaded model being vision-capable —
    // a text-only model makes --screenshots ineffective.
    const answer: OllamaMessage = {
      role: 'tool',
      content: toolResult.result,
      tool_name: toolResult.toolName,
      images: toolResult.screenshot ? [toolResult.screenshot] : undefined,
    };
    return this.send([...this.messages, answer], options);
  }

  /** Asks for the next turn of a conversation, which then goes on from there. */
  private async send(
    messages: OllamaMessage[],
    { maxOutputTokens = AGENT_MAX_OUTPUT_TOKENS, signal }: ProviderCallOptions = {},
  ): Promise<ProviderTurn> {
    const requestIndex = ++this.requestIndex;
    this.logger.debug('provider.request_started', 'Ollama request started', {
      provider: 'ollama',
      model: this.model,
      requestIndex,
    });
    const startedAt = Date.now();

    const timeout = AbortSignal.timeout(OLLAMA_REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          messages,
          tools: toOllamaTools(this.tools),
          stream: false,
          // Thinking models default to verbose chain-of-thought before answering, which is slow
          // for a single tool-call decision. Trade-off: may reduce tool-calling accuracy.
          think: false,
          options: { num_predict: maxOutputTokens },
        }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeout.aborted) {
        throw new Error(`Ollama did not answer within ${OLLAMA_REQUEST_TIMEOUT_MS / 1000}s (${this.baseUrl}).`, {
          cause: error,
        });
      }
      throw new Error(
        `Cannot reach Ollama at ${this.baseUrl}. Is it running? Set OLLAMA_HOST if it listens elsewhere.`,
        { cause: error },
      );
    }

    if (!response.ok) {
      throw new Error(`Ollama request failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
    }

    const data = (await response.json()) as OllamaChatResponse;
    this.logger.debug('provider.response_received', 'Ollama response received', {
      provider: 'ollama',
      model: this.model,
      requestIndex,
      durationMs: Date.now() - startedAt,
      promptTokens: data.prompt_eval_count,
      outputTokens: data.eval_count,
    });

    const text = data.message.content ?? '';
    if (data.done_reason === 'length') return { type: 'text', text, incompleteReason: OUTPUT_LIMIT };

    const toolCalls = data.message.tool_calls ?? [];
    if (toolCalls.length > 1) {
      this.logger.debug(
        'provider.multiple_tool_calls',
        'Ollama returned multiple tool calls; processing only the first',
        {
          provider: 'ollama',
          model: this.model,
          requestIndex,
          count: toolCalls.length,
          tools: toolCalls.map((call) => call.function.name),
        },
      );
    }

    const toolCall = toolCalls[0];
    if (toolCall) {
      // Keep only the call that receives a result on the next request. Leaving the other calls
      // in history makes Ollama expect tool results that the single-action agent never sends.
      this.messages = [...messages, { ...data.message, tool_calls: [toolCall] }];
      return {
        type: 'tool_call',
        toolCall: {
          id: `call-${this.nextCallId++}`,
          name: toolCall.function.name,
          input: toolCall.function.arguments,
        },
      };
    }

    this.messages = [...messages, data.message];
    return { type: 'text', text };
  }
}
