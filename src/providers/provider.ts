export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  toolName: string;
  result: string;
  /** Base64 JPEG, no data-URI prefix. Only consumed by providers that implement vision fallback — others ignore it. */
  screenshot?: string;
}

/**
 * Upper bound of one model answer, not a target: only generated tokens are billed. A tool call is small, but a model
 * that thinks before answering spends this budget on the thinking first, and a limit that is too low ends the turn
 * empty before any call is made.
 */
export const AGENT_MAX_OUTPUT_TOKENS = 4096;

/** The `incompleteReason` of an answer that reached the limit of its request before it was done, whatever the provider
 * calls that. */
export const OUTPUT_LIMIT = 'output limit';

export type ProviderTurn =
  { type: 'tool_call'; toolCall: ToolCall } | { type: 'text'; text: string; incompleteReason?: string };

export interface ProviderCallOptions {
  signal?: AbortSignal;
  /** The limit of this answer, in place of `AGENT_MAX_OUTPUT_TOKENS`. */
  maxOutputTokens?: number;
  /** Asked after the model ended the exploration: whether what it did last is to be recorded before that. */
  beforeEnding?: boolean;
}

/**
 * A conversation with a model. An answer that ends at `OUTPUT_LIMIT` does not become a part of it, a tool call that
 * was cut off least of all: the same call can be made again, with a higher limit.
 */
export interface LlmProvider {
  start(params: {
    systemPrompt: string;
    tools: ToolDefinition[];
    initialInput: string;
    /** Base64 JPEG, no data-URI prefix. Only consumed by providers that implement vision fallback. */
    screenshot?: string;
    /** Optional per-request output budget for one-shot operations such as response planning. */
    maxOutputTokens?: number;
    signal?: AbortSignal;
    beforeEnding?: boolean;
  }): Promise<ProviderTurn>;

  continue(toolResult: ToolResult, options?: ProviderCallOptions): Promise<ProviderTurn>;
}
