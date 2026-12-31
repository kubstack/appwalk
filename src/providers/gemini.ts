import { GoogleGenAI } from '@google/genai';
import type { Content, Part } from '@google/genai';
import type { LlmProvider, ProviderCallOptions, ProviderTurn, ToolDefinition, ToolResult } from './provider.js';
import { AGENT_MAX_OUTPUT_TOKENS, OUTPUT_LIMIT } from './provider.js';
import { estimateRequestTokens, sharedRateLimitCoordinator, type RateLimitCoordinator } from './rate-limit.js';
import { Logger } from '../logging/logger.js';
import { providerStatus, requestTimeoutMs, withHostedProviderRequest } from './request-policy.js';

function toGeminiTools(tools: ToolDefinition[]) {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parametersJsonSchema: tool.inputSchema,
      })),
    },
  ];
}

/** Gemini says how long to wait in the body of a 429: `{"@type":".../RetryInfo","retryDelay":"37s"}`. */
export function geminiRetryDelayMs(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : '';
  const seconds = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message)?.[1];
  return seconds === undefined ? undefined : Math.ceil(Number(seconds) * 1000) + 1_000;
}

export class GeminiProvider implements LlmProvider {
  private readonly client: GoogleGenAI;
  private readonly model: string;
  private systemPrompt = '';
  private tools: ReturnType<typeof toGeminiTools> = [];
  // Full growing history, resent on every request — implicit caching only detects a
  // repeated prefix if it's literally present in the request.
  private contents: Content[] = [];
  private requestIndex = 0;
  /** The id the model gave its pending tool call, if it gave one; the answer must carry the same. */
  private pendingCallId: string | undefined;
  private readonly logger: Logger;

  constructor(
    apiKey: string,
    model: string,
    logger = new Logger('quiet'),
    /** Shared by every provider of the process, since they all draw on one account's quota; a test passes its own. */
    private readonly rateLimits: RateLimitCoordinator = sharedRateLimitCoordinator,
  ) {
    this.client = new GoogleGenAI({
      apiKey,
      // The SDK defaults to `v1`, which lacks the `gemini-*-latest` aliases and some preview models.
      apiVersion: 'v1beta',
      httpOptions: { retryOptions: { attempts: 1 } },
    });
    this.model = model;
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
    this.systemPrompt = params.systemPrompt;
    this.tools = toGeminiTools(params.tools);
    const parts: Part[] = [{ text: params.initialInput }];
    if (params.screenshot) {
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: params.screenshot } });
    }
    return this.send([{ role: 'user', parts }], params);
  }

  async continue(toolResult: ToolResult, options?: ProviderCallOptions): Promise<ProviderTurn> {
    const parts: Part[] = [
      {
        functionResponse: {
          ...(this.pendingCallId ? { id: this.pendingCallId } : {}),
          name: toolResult.toolName,
          response: { output: toolResult.result },
        },
      },
    ];
    if (toolResult.screenshot) {
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: toolResult.screenshot } });
    }
    return this.send([...this.contents, { role: 'user', parts }], options);
  }

  /** Asks for the next turn of a conversation, which then goes on from there. */
  private async send(
    contents: Content[],
    { maxOutputTokens = AGENT_MAX_OUTPUT_TOKENS, signal }: ProviderCallOptions = {},
  ): Promise<ProviderTurn> {
    const requestIndex = ++this.requestIndex;
    this.logger.debug('provider.request_started', 'Gemini request started', {
      provider: 'gemini',
      model: this.model,
      requestIndex,
    });
    const startedAt = Date.now();

    const timeoutMs = requestTimeoutMs(maxOutputTokens);
    const request = {
      model: this.model,
      contents,
      config: {
        systemInstruction: this.systemPrompt,
        tools: this.tools,
        maxOutputTokens,
        httpOptions: { timeout: timeoutMs },
      },
    };
    const result = await withHostedProviderRequest<Awaited<ReturnType<typeof this.client.models.generateContent>>>(
      async (attemptSignal) =>
        this.client.models.generateContent({
          ...request,
          config: { ...request.config, abortSignal: attemptSignal },
        }),
      {
        provider: 'Gemini',
        model: this.model,
        requestIndex,
        signal,
        timeoutMs,
        logger: this.logger,
        beforeAttempt: (attemptSignal) =>
          this.rateLimits.acquire(
            `gemini:${this.model}`,
            estimateRequestTokens(request, maxOutputTokens),
            this.logger,
            attemptSignal,
          ),
        retryDelayMs: (error) =>
          providerStatus(error) === 429
            ? (geminiRetryDelayMs(error) ?? this.rateLimits.retryDelayMs(`gemini:${this.model}`))
            : undefined,
      },
    );
    const response = result;
    const responseHeaders = response.sdkHttpResponse?.headers;
    if (responseHeaders) this.rateLimits.observe(`gemini:${this.model}`, new Headers(responseHeaders));

    const usage = response.usageMetadata;
    this.logger.debug('provider.response_received', 'Gemini response received', {
      provider: 'gemini',
      model: this.model,
      requestIndex,
      durationMs: Date.now() - startedAt,
      inputTokens: usage?.promptTokenCount ?? 0,
      cachedTokens: usage?.cachedContentTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
      totalTokens: usage?.totalTokenCount ?? 0,
    });

    if (response.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
      return { type: 'text', text: response.text ?? '', incompleteReason: OUTPUT_LIMIT };
    }

    const candidateContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls;

    if (candidateContent && functionCalls && functionCalls.length > 0) {
      if (functionCalls.length > 1) {
        this.logger.debug(
          'provider.multiple_tool_calls',
          'Gemini returned multiple tool calls; processing only the first',
          {
            provider: 'gemini',
            model: this.model,
            requestIndex,
            count: functionCalls.length,
            tools: functionCalls.map((call) => call.name),
          },
        );
      }
      // Only act on the first call — keep history consistent with what we'll respond to.
      const firstCallPart = (candidateContent.parts ?? []).find((p: Part) => p.functionCall);
      this.contents = [...contents, { role: 'model', parts: firstCallPart ? [firstCallPart] : [] }];

      const [call] = functionCalls;
      this.pendingCallId = call?.id;
      return {
        type: 'tool_call',
        toolCall: {
          id: call?.id ?? call?.name ?? '',
          name: call?.name ?? '',
          input: call?.args ?? {},
        },
      };
    }

    this.contents = candidateContent ? [...contents, candidateContent] : contents;
    return { type: 'text', text: response.text ?? '' };
  }
}
