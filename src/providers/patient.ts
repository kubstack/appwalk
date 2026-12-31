import type { Logger } from '../logging/logger.js';
import {
  AGENT_MAX_OUTPUT_TOKENS,
  OUTPUT_LIMIT,
  type LlmProvider,
  type ProviderCallOptions,
  type ProviderTurn,
  type ToolResult,
} from './provider.js';
import { providerStatus } from './request-policy.js';

/** For an answer that did not fit into the usual limit. Not every model allows an answer this long. */
export const PATIENT_MAX_OUTPUT_TOKENS = 4 * AGENT_MAX_OUTPUT_TOKENS;

/** What a provider answers to a request it takes for a wrong one. */
const REFUSED = new Set([400, 422]);

/**
 * Asks once more, with a higher limit, when the model came to the end of the limit before it said what to do. A model
 * that thinks before it answers does that on a difficult page. A caller that sets its own limit is left with it.
 */
export class PatientProvider implements LlmProvider {
  constructor(
    private readonly inner: LlmProvider,
    private readonly logger?: Logger,
  ) {}

  start(params: Parameters<LlmProvider['start']>[0]): Promise<ProviderTurn> {
    return this.completed(params, (options) => this.inner.start({ ...params, ...options }));
  }

  continue(toolResult: ToolResult, options: ProviderCallOptions = {}): Promise<ProviderTurn> {
    return this.completed(options, (changed) => this.inner.continue(toolResult, { ...options, ...changed }));
  }

  private async completed(
    { maxOutputTokens }: ProviderCallOptions,
    ask: (options: Pick<ProviderCallOptions, 'maxOutputTokens'>) => Promise<ProviderTurn>,
  ): Promise<ProviderTurn> {
    const turn = await ask({});
    if (turn.type !== 'text' || turn.incompleteReason !== OUTPUT_LIMIT || maxOutputTokens !== undefined) return turn;
    this.logger?.warn('The answer of the model was cut off at its length limit; asking once more with a higher one.');
    try {
      return await ask({ maxOutputTokens: PATIENT_MAX_OUTPUT_TOKENS });
    } catch (error) {
      if (!REFUSED.has(providerStatus(error) ?? 0)) throw error;
      this.logger?.debug('provider.higher_limit_refused', 'The model does not allow a longer answer', {
        error: (error as Error).message,
      });
      return turn;
    }
  }
}
