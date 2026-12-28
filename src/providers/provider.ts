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

export type ProviderTurn =
  { type: 'tool_call'; toolCall: ToolCall } | { type: 'text'; text: string; incompleteReason?: string };

export interface ProviderCallOptions {
  signal?: AbortSignal;
  /** Asked after the model ended the exploration: whether what it did last is to be recorded before that. */
  beforeEnding?: boolean;
}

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
