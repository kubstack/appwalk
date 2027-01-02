import { isValidBurstCount, MODEL_SNAPSHOT_MAX_CHARS } from '../limits.js';
import { isPointerInterceptionError } from '../browser/actions.js';
import type { ProviderTurn } from '../providers/provider.js';
import type { ExpectationObservation } from '../types.js';
import type { FlowOutcome, FlowResult, LoopStep } from './loop-types.js';
import type { Redactor } from '../security/redaction.js';
import type { StepResult } from '../types.js';
import { actionLabel, onlyChecks } from './steps.js';
import { checksOf, failedChecks, unsettledFailures } from './flow-checks.js';
import { pageContent } from './page-content.js';
import type { UncheckedCount } from './unchecked-counts.js';

export function actionBudgetCost(toolCall: { name: string; input: Record<string, unknown> }): number {
  if (toolCall.name !== 'burst') return 1;
  const count = toolCall.input.count;
  return isValidBurstCount(count) ? count : 1;
}

export const DEFAULT_CONTEXT_CHECKPOINT_ACTIONS = 8;
export const CHECKPOINT_ACTIONS = 10;
export const CHECKPOINT_FLOW_SUMMARY_MAX_CHARS = 500;
/** Consecutive invalid `flowComplete` calls tolerated before the run ends, those of a flow without a step included.
 * They cost no action budget, so this is the only bound on a model that keeps sending one. */
export const MAX_INVALID_FLOW_COMPLETES = 3;

/** The answer to a `flowComplete` of a flow in which nothing was done, such as the ending of the flow before it sent
 * once more: recorded, it would tell the same problem twice. */
export const NOTHING_DONE =
  'Not recorded: nothing was done in this flow yet. A flow you completed before is recorded already and is not to be sent again. To report something about the page as it is now, check it with verifyExpectation first; otherwise go on with a different flow.';

/** The answer to a flow of a walk with a scope that ends as not tested before anything was done in it. The agent says so
 * when it cannot go on, whether or not something of the scope is left, so it is asked which of the two it is. */
export const NOTHING_DONE_OF_SCOPE =
  'Not recorded: nothing was done in this flow yet. If the actions left are enough for a different flow, go on with it. If they are not, and no flow has finished some part of the scope the user asked for, call `flowComplete` once more with outcome `not_tested` and name each such part in `scopeLeft`, with why it was not finished: the user is told so. If every part was finished, end the exploration, or send an empty `scopeLeft`.';

/** What an agent that was sent back is told about going on without answering. */
const MOVING_ON =
  'Any other action completes this flow the way you described it and is the first action of a new flow, on the starting page.';

/** The answer to a `flowComplete` that no check of the flow supports. */
export const MISSING_CHECK =
  'Not completed yet. This flow has no check that shows its outcome. Without one it may not be confirmed, and its test would not notice when the application stops doing this. While the page still shows the outcome, call verifyExpectation on a concrete sign of it (a message, the new or changed value, an address, an item that is gone; for a problem, a check that fails shows it too), then call flowComplete again. If there is nothing to check, call flowComplete again as it was. ' +
  MOVING_ON;

const REPEATED_WRITES = (writes: readonly string[]): string =>
  `The application accepted the same request several times:\n${pageContent(writes.join('\n'))}`;

/** What an agent is told right after a burst, while it can still go and look at what came of it. */
export function repeatedWritesNote(writes: readonly string[]): string | undefined {
  if (writes.length === 0) return undefined;
  return `${REPEATED_WRITES(writes)}\nEach of them may have saved something, whatever the page says. Before you complete this flow, go where the result is listed and check how many there are, or which value it ended on, with a count, value or containsText check that has the number in it.`;
}

/** The answer to an agent that calls a flow fine without having looked at what its burst repeated. */
export function repeatsQuestion(writes: readonly string[]): string | undefined {
  if (writes.length === 0) return undefined;
  return `Not completed yet: you say that the application behaved as expected. ${REPEATED_WRITES(writes)}\nNo check of this flow shows whether that is right. If this page shows how many were made, or which value it ended on, call verifyExpectation with a count, value or containsText check that has the number in it, then call flowComplete again. If more came of it than should have, call flowComplete with outcome \`problem\`. If this page does not show it, call flowComplete with outcome \`not_tested\` and say so. ${MOVING_ON}`;
}

const COUNTS = (counts: readonly UncheckedCount[]): string => {
  const lines = counts.map(({ before, now }) =>
    before === now ? `- "${now}" says the same as before` : `- "${before}" now says "${now}"`,
  );
  return `This flow saved something, and no check looked at what these counts of the page say since:\n${pageContent(lines.join('\n'))}`;
};

/** What to do about the counts that a flow left unchecked, or nothing when there are none. */
export function uncheckedCountsNote(counts: readonly UncheckedCount[]): string {
  if (counts.length === 0) return '';
  return `${COUNTS(counts)}\nJudge for each whether what you did should have changed it, and by how much. If it should have, call verifyExpectation with the text it should say now, whether it says it or not. Leave out a count that has nothing to do with this flow.`;
}

/** The answer to an agent that calls a flow fine without having looked at a count that the flow may have changed. */
export function countsQuestion(counts: readonly UncheckedCount[]): string | undefined {
  if (counts.length === 0) return undefined;
  return `Not completed yet. ${uncheckedCountsNote(counts)} Then call flowComplete again: as it was, or with outcome \`problem\` when a count is wrong. ${MOVING_ON}`;
}

/** Steps a flow may still take for the check it was sent back for when the action budget is spent: without a check the
 * whole flow could not be confirmed. */
export const MAX_CHECK_STEPS_BEYOND_BUDGET = 5;

const numberedList = (texts: readonly string[]): string =>
  texts.map((text, index) => `${index + 1}. ${text}`).join('\n');

/** Why a check cannot be made under the number it was given, if so: what it counts for hangs on the user's expectation
 * behind that number. Without expectations of the user the number stands for nothing. */
export function unknownExpectation(
  input: Record<string, unknown>,
  expectations: readonly string[] = [],
): string | undefined {
  const number = input.expectationIndex as number;
  if (expectations.length === 0 || expectations[number - 1] !== undefined) return undefined;
  return `verifyExpectation: there is no expectation ${number}. Use the number of one of these, the closest one when what you check belongs to none of them:\n${numberedList(expectations)}`;
}

/** Reminds of the user's expectations that no flow has checked, or says nothing when there are none. */
export function uncheckedExpectationsNote(expectations: string[], observations: ExpectationObservation[]): string {
  const checked = new Set(observations.map(({ expectationIndex }) => expectationIndex));
  const unchecked = expectations
    .map((text, index) => ({ number: index + 1, text }))
    .filter(({ number }) => !checked.has(number));
  if (unchecked.length === 0) return '';
  const list = unchecked.map(({ number, text }) => `${number}. ${text}`).join('\n');
  return `\n\nThe user's expectations that have no check yet:\n${list}\nCheck those that this flow showed, as far as the page still shows it.`;
}

/** The answer to an agent that ends the exploration in the middle of a flow, which would be lost without a word. */
export const UNREPORTED =
  'Not ended yet: what you did in the current flow is not recorded, so nothing of it would be in the report. If it showed how the application behaves, well or badly, call `flowComplete` now and say so. If it showed nothing, end the exploration again.';

/** What may still be done in a flow that was sent back for a check: the check, and getting its target into view. */
export function belongsToCheck(turn: ProviderTurn): boolean {
  return turn.type === 'tool_call' && (onlyChecks(turn.toolCall.name) || turn.toolCall.name === 'scroll');
}

/**
 * What the agent says about the flow it completed. It ends up in report titles and generated test names, and goes back
 * to the provider as context for the next flow, so it is redacted here, once, like a plain-text ending is.
 */
export function readCompletion(
  input: Record<string, unknown>,
  redactor: Redactor,
  steps: readonly LoopStep[] = [],
  expectations: readonly string[] = [],
): Pick<
  FlowResult,
  'finalText' | 'title' | 'outcome' | 'problem' | 'problemChecks' | 'brokenExpectations' | 'problemPageFault'
> {
  const finalText = redactor.text(input.summary as string);
  const title = typeof input.title === 'string' ? redactor.text(input.title) : undefined;
  const outcome = input.outcome as FlowOutcome;
  if (outcome !== 'problem') return { finalText, title, outcome, problem: undefined };
  // A problem named without its own description is still described by the summary.
  const problem = typeof input.problem === 'string' ? redactor.text(input.problem) : finalText;
  const problemPageFault = input.pageFault as FlowResult['problemPageFault'];
  return {
    finalText,
    title,
    outcome,
    problem,
    problemChecks: namedChecks(input.failedChecks as number[] | undefined, steps, expectations),
    brokenExpectations: (input.brokenExpectations as number[] | undefined)?.filter(
      (number) => expectations[number - 1] !== undefined,
    ),
    problemPageFault,
  };
}

/** The parts of the scope that no flow has finished, as the agent says, in one text: '' when nothing is left. An agent
 * that leaves that open may only have told it in its summary, which then counts: a part that was missed must not go
 * unnoticed. */
export function readScopeLeft(input: Record<string, unknown>, redactor: Redactor): string {
  const parts = (input.scopeLeft as string[] | undefined) ?? [input.summary as string];
  return redactor.text(parts.join('; ').replaceAll('.; ', '; '));
}

/** The failed checks the agent named, with every failed check of a user's own expectation it named none of, unless a
 * later check settled it: which check looked in the wrong place is the agent's to say, but not that a broken expectation
 * is no problem. Undefined when it did not say. */
function namedChecks(
  named: readonly number[] | undefined,
  steps: readonly LoopStep[],
  expectations: readonly string[],
): number[] | undefined {
  if (!named) return undefined;
  const observations = checksOf(steps).map(({ result }) => result!.expectation!);
  const expectationOf = (number: number): number => observations[number - 1]!.expectationIndex;
  const failed = failedChecks(steps);
  const meant = failed.filter((number) => named.includes(number));
  const answered = new Set(meant.map(expectationOf));
  const leftOpen = unsettledFailures(observations).filter(
    (number) => expectations[expectationOf(number) - 1] !== undefined && !answered.has(expectationOf(number)),
  );
  return failed.filter((number) => meant.includes(number) || leftOpen.includes(number));
}

/** Whether the agent named checks as the ones that show the problem, but none of them failed: it miscounted. */
function namesOnlyOthers(named: readonly number[] | undefined, failed: readonly number[]): boolean {
  return named !== undefined && named.length > 0 && !named.some((number) => failed.includes(number));
}

/**
 * What is still to be said about a problem before it can be judged and tested, or nothing: which of the failed checks
 * show it, which of the user's expectations it breaks, and whether it is the fault of the page that Appwalk announced.
 */
export function openQuestionsAbout(
  input: Record<string, unknown>,
  { outcome, problemChecks, brokenExpectations, problemPageFault }: ReturnType<typeof readCompletion>,
  steps: readonly LoopStep[],
  announced: readonly string[],
  expectations: readonly string[] = [],
): string | undefined {
  if (outcome !== 'problem') return undefined;
  const checks = checksOf(steps);
  const numbers = failedChecks(steps);
  const failed = numbers.map((number) => `${number}. ${describeCheck(checks[number - 1]!)}`);
  const unclearChecks =
    problemChecks === undefined || namesOnlyOthers(input.failedChecks as number[] | undefined, numbers);
  const questions = [
    ...(unclearChecks && failed.length > 0
      ? [
          `Which of these failed checks show the problem? Name them in \`failedChecks\`, without any that failed only because you looked in the wrong place or expected a wrong value ([] if none shows it):\n${failed.join('\n')}`,
        ]
      : []),
    ...(brokenExpectations === undefined && expectations.length > 0
      ? [
          `Which of the user's expectations does the problem break? Name them in \`brokenExpectations\`, or [] if they all hold in spite of it:\n${numberedList(expectations)}`,
        ]
      : []),
    ...(problemPageFault === undefined && announced.length > 0
      ? [
          `Is the problem what Appwalk said about the page? Answer in \`pageFault\` with the first word of that line, or with none:\n${announced.join('\n')}`,
        ]
      : []),
  ];
  if (questions.length === 0) return undefined;
  return `Not completed yet: call flowComplete again as it was, with the answer added. ${MOVING_ON}\n\n${questions.join('\n\n')}`;
}

/** Asks about a flow that is said to be fine although the last thing checked in it was not. An earlier check that failed
 * is not asked about: the agent looked again after it. */
export function contradictionIn(outcome: FlowOutcome, steps: readonly LoopStep[]): string | undefined {
  const checks = checksOf(steps);
  const last = checks.at(-1);
  if (outcome !== 'as_expected' || last?.result?.expectation?.status !== 'violated') return undefined;
  return `Not completed yet: you say that the application behaved as expected, but the last check of this flow failed:\n${checks.length}. ${describeCheck(last)}\n\nCompare what the page showed with what should be there. If the application got it wrong, call flowComplete again with outcome \`problem\`, say what is wrong, and name the check in \`failedChecks\`. If you looked in the wrong place or expected a wrong value, check what the page does show and call flowComplete again. ${MOVING_ON}`;
}

function describeCheck({ result }: LoopStep): string {
  const { assertion, value, detail } = result!.expectation!;
  return `${assertion}${value === undefined ? '' : ` ${JSON.stringify(value)}`}: ${detail}`;
}

/** Whether a check backs the outcome: one that held, or for a problem also one that failed. */
export function hasCheckOf(outcome: FlowOutcome, steps: readonly LoopStep[]): boolean {
  return steps.some(({ result }) => {
    const status = result?.expectation?.status;
    return status === 'met' || (outcome === 'problem' && status === 'violated');
  });
}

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

/** The state the page was left in by the last step that produced one, or undefined when none did. Checks result
 * *presence*, not field truthiness — a step with a real but empty snapshot must not be skipped; only a step with
 * no result at all (an error) falls through to an earlier entry. */
export function lastStepResult(history: readonly LoopStep[]): StepResult | undefined {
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

function interruptedNote(reason: string): string {
  return `The flow you were in could not go on after your last action:\n${pageContent(reason)}\nAppwalk recorded that and ended the flow, so do not report it again.`;
}

export function nextFlowInput(
  flows: FlowResult[],
  currentSnapshot: StepResult,
  remainingSteps: number,
  {
    firstAction,
    interrupted,
  }: {
    /** The action that already began the new flow, with what is to be said about it. */
    firstAction?: { step: LoopStep; notes: readonly string[] };
    /** Why the flow before could not go on. The agent does not know yet that it is over. */
    interrupted?: string;
  } = {},
): string {
  const completedFlows = flows
    .slice(-5)
    .map(
      (flow, index) =>
        `${index + 1}. ${clipForCheckpoint(flow.title ?? flow.finalText, CHECKPOINT_FLOW_SUMMARY_MAX_CHARS)}`,
    )
    .join('\n');
  const start = firstAction
    ? `Your last action was carried out as the first one of a new flow, on the starting page, because the flow before is complete.\n${describeFirstAction(firstAction)}\n\nGo on from the current page with a genuinely different flow.`
    : `${interrupted === undefined ? 'A previous flow is complete.' : interruptedNote(interrupted)} Start a genuinely different flow from the current starting page.`;
  return `${start} Do not repeat a completed flow or its exact inputs. Each flow begins with the browser as it was when the exploration began, signed in again if a login was given; what earlier flows saved in the application is still there. Choose exactly one next tool call.

Completed flows:
${completedFlows || '(none)'}

Current page:
${pageObservation(currentSnapshot)}

${remainingBudgetLine(remainingSteps)}`;
}

function describeFirstAction({ step, notes }: { step: LoopStep; notes: readonly string[] }): string {
  const { toolCall, error } = step;
  const action = actionDescription(toolCall!.name, toolCall!.input);
  return [`${action}: ${error ? `failed\n${pageContent(clipForCheckpoint(error, 500))}` : 'done'}`, ...notes].join(
    '\n',
  );
}
