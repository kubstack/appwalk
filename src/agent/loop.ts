import type { Page } from 'playwright';
import { logError } from '../logging/logger.js';
import type { LlmProvider } from '../providers/provider.js';
import { defaultRedactor } from '../security/redaction.js';
import { Exploration } from './exploration.js';
import type { AgentLoopOptions } from './loop-options.js';
import type { LoopResult } from './loop-types.js';

export { buildSystemPrompt } from './system-prompt.js';
export type { AgentLoopOptions } from './loop-options.js';
export type { FlowResult, LoopResult, LoopStep, LoopStopReason } from './loop-types.js';

/**
 * Explores the application flow after flow, and always returns what it found. The provider, the browser and
 * the page can all fail partway through, and by then flows may already be complete and worth verifying; a
 * failure therefore ends the exploration (`stopReason: 'error'`) instead of discarding them. A cancellation
 * is the user's decision, not a failure: it ends the exploration the same way (`stopReason: 'cancelled'`), so
 * what was already found is reported rather than lost.
 */
export async function runAgentLoop(page: Page, provider: LlmProvider, options: AgentLoopOptions): Promise<LoopResult> {
  // Held out here, so a failure anywhere inside can still report what was found before it.
  const exploration = new Exploration(page, provider, options);
  try {
    return await exploration.run();
  } catch (error) {
    const completedFlows = exploration.flows.length;
    if (options.signal?.aborted) {
      options.logger?.debug('exploration.cancelled', 'Exploration was cancelled', { completedFlows });
      return exploration.result('cancelled');
    }
    options.logger?.debug('exploration.failed', 'Exploration ended with an error', {
      completedFlows,
      error: logError(error),
    });
    const message = error instanceof Error ? error.message : String(error);
    return { ...exploration.result('error'), error: (options.redactor ?? defaultRedactor).text(message) };
  }
}
