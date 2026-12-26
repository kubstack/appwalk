import { isValidBurstCount } from '../limits.js';
import { isPointerInterceptionError } from '../browser/actions.js';
import type { ExpectationObservation } from '../types.js';
import type { ExpectationResult, FlowResult, LoopStep } from './loop-types.js';
import type { StepResult } from '../types.js';
import { actionLabel } from './action-labels.js';
import { pageContent } from './page-content.js';

export function actionBudgetCost(toolCall: { name: string; input: Record<string, unknown> }): number {
  if (toolCall.name !== 'burst') return 1;
  const count = toolCall.input.count;
  return isValidBurstCount(count) ? count : 1;
}

export const DEFAULT_CONTEXT_CHECKPOINT_ACTIONS = 8;
const MODEL_SNAPSHOT_MAX_CHARS = 18_000;
export const CHECKPOINT_ACTIONS = 10;
export const CHECKPOINT_FLOW_SUMMARY_MAX_CHARS = 500;
export const MAX_EMPTY_FLOW_ENDINGS = 3;
/** Consecutive invalid `flowComplete` calls tolerated before the run ends. They cost no action budget, so this is
 * the only bound on a model that keeps sending one. */
export const MAX_INVALID_FLOW_COMPLETES = 3;

export function actionFailureReason(error: string): string {
  // The first line is Playwright's message; the call log under it also lists request and response headers, whose
  // words (`keep-alive: timeout=5`) say nothing about why the action failed.
  const message = error.split('\n')[0] ?? error;
  if (/strict mode violation/i.test(message)) return 'the locator matched more than one element';
  // A covered target times out; only the call log names the element that covered it.
  if (isPointerInterceptionError(error)) return 'another element blocked the interaction';
  if (/timeout/i.test(message)) return 'the target did not become available in time';
  return message.replace(/^locator\.[^:]+:\s*/i, '');
}

export function actionDescription(name: string, input: Record<string, unknown>): string {
  const label = actionLabel(name);
  if (name === 'setViewportSize') return `${label} to ${input.width}x${input.height}`;
  if (name === 'navigate') return `${label} to target page`;
  if (name === 'dragAndDrop') return `${label} ${input.source} -> ${input.target}`;
  if (typeof input.locator === 'string') return `${label} ${input.locator}`;
  return label;
}

export function aggregateExpectationResults(
  expectations: string[],
  observations: Array<ExpectationObservation & { flowIndex: number; historyIndex: number }>,
): ExpectationResult[] {
  return expectations.map((text, index) => {
    const matching = observations.filter((observation) => observation.expectationIndex === index + 1);
    const status = matching.some((observation) => observation.status === 'violated')
      ? 'violated'
      : matching.some((observation) => observation.status === 'met')
        ? 'met'
        : 'unknown';
    return { expectationIndex: index + 1, text, status, observations: matching };
  });
}

/** The state the page was left in by the last step that produced one, or undefined when none did. Checks result
 * *presence*, not field truthiness — a step with a real but empty snapshot must not be skipped; only a step with
 * no result at all (an error) falls through to an earlier entry. */
export function lastStepResult(history: LoopStep[]): StepResult | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const result = history[i]?.result;
    if (result) return result;
  }
  return undefined;
}

export function clipForCheckpoint(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const headChars = Math.floor(maxChars * 0.7);
  const tailChars = maxChars - headChars;
  return `${value.slice(0, headChars)}\n...[snapshot clipped]...\n${value.slice(-tailChars)}`;
}

/** What the model is shown of a page: its address and its snapshot, clipped, as data from the application. */
export function pageObservation(page: Pick<StepResult, 'url' | 'snapshot'>): string {
  return pageContent(`URL: ${page.url}\n${clipForCheckpoint(page.snapshot, MODEL_SNAPSHOT_MAX_CHARS)}`);
}

/** The action budget left, as the agent is told it after every action and at every new context. With none left, the
 * agent is told to end the flow while it still can report what it observed. */
export function remainingBudgetLine(remainingSteps: number): string {
  const line = `Remaining loop budget: ${remainingSteps} steps.`;
  if (remainingSteps > 0) return line;
  return `${line} That was the last action: call \`flowComplete\` now, and describe what your checks actually showed.`;
}

export function checkpointInput(
  history: LoopStep[],
  flowStartIndex: number,
  currentSnapshot: StepResult,
  flows: FlowResult[],
  remainingSteps: number,
  lastActionNotes: readonly string[] = [],
): string {
  const recentActions = history
    .slice(Math.max(flowStartIndex, history.length - CHECKPOINT_ACTIONS))
    .map((step, index) => {
      const action = step.toolCall ? `${step.toolCall.name} ${JSON.stringify(step.toolCall.input)}` : '(no tool call)';
      const outcome = step.error
        ? `error: ${pageContent(clipForCheckpoint(step.error, 500))}`
        : step.result
          ? `URL: ${pageContent(step.result.url)}`
          : 'no result';
      return `${index + 1}. ${clipForCheckpoint(action, 900)} -> ${outcome}`;
    })
    .join('\n');
  const completedFlows = flows
    .slice(-5)
    .map(
      (flow, index) =>
        `${index + 1}. ${clipForCheckpoint(flow.title ?? flow.finalText, CHECKPOINT_FLOW_SUMMARY_MAX_CHARS)}`,
    )
    .join('\n');

  return `Context checkpoint. Continue the same browser exploration from the current page; browser state and the action evidence are preserved. Do not repeat completed actions just because the conversation was compacted. Choose exactly one next tool call.

Completed flows:
${completedFlows || '(none)'}

Recent actions in the current flow:
${recentActions || '(none)'}

Current page:
${pageObservation(currentSnapshot)}
${lastActionNotes.length > 0 ? `\nResult of the last action:\n${lastActionNotes.join('\n')}\n` : ''}
${remainingBudgetLine(remainingSteps)}`;
}

export function nextFlowInput(flows: FlowResult[], currentSnapshot: StepResult, remainingSteps: number): string {
  const completedFlows = flows
    .slice(-5)
    .map(
      (flow, index) =>
        `${index + 1}. ${clipForCheckpoint(flow.title ?? flow.finalText, CHECKPOINT_FLOW_SUMMARY_MAX_CHARS)}`,
    )
    .join('\n');
  return `A previous flow is complete. Start a genuinely different flow from the current starting page. Do not repeat a completed flow or its exact inputs. Choose exactly one next tool call.

Completed flows:
${completedFlows || '(none)'}

Current page:
${pageObservation(currentSnapshot)}

${remainingBudgetLine(remainingSteps)}`;
}
