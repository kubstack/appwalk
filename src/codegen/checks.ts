import { checksOfProblem } from '../agent/flow-checks.js';
import { leavesDocument, onlyChecks, opensPage } from '../agent/steps.js';
import { DISPLAY_FAULTS_NAME } from '../browser/display-faults.js';
import { focusHolders, HAS_KEYBOARD_FOCUS_NAME } from '../browser/keyboard-focus.js';
import { PAGE_FITS_WIDTH_NAME } from '../browser/page-width.js';
import type { EvidenceEntry } from '../evidence/log.js';
import {
  EXPECTATION_ASSERTIONS,
  EXPECTATION_MATCHERS,
  holdsBeforeLoading,
  isMeasured,
} from '../expectation-matchers.js';
import { framesOfLocator } from '../locator-syntax.js';
import { acrossElements, escapeRegExp } from '../regexp.js';
import { findCredentialReferences } from '../security/credential-references.js';
import type { ExpectationObservation } from '../types.js';
import { withoutNumbers } from './changing-numbers.js';
import { escapeJsString, toLocatorExpression } from './locator.js';
import type { ExpectedTestResult, FlowEntries } from './suite-types.js';

const PROBLEM_CHECK_COMMENT = '// Did not hold when Appwalk ran this flow: the test fails until the problem is fixed.';

/** What should not be there is not on a page that failed to load either, so a test of it first asks for the page. */
const PAGE_LOADED_STATEMENT =
  "await expect.poll(() => page.locator('body').ariaSnapshot(), 'The page shows nothing').not.toBe('');";
const SERVER_ANSWERED_STATEMENT =
  "expect(requests.serverErrorsOn(page), 'The server failed to answer the page').toEqual([]);";

/** The checks that show the problem of a flow, or undefined for a flow that reports none. */
export type ProblemChecks = ReadonlySet<EvidenceEntry> | undefined;

export function problemChecksIn(entries: readonly EvidenceEntry[], flow: FlowEntries): ProblemChecks {
  return flow.reportsProblem ? new Set(checksOfProblem(entries, flow.problemChecks)) : undefined;
}

/**
 * The lines that repeat the check of one step. A check that did not hold is only written when it shows the problem the
 * flow reports, for the agent may as well have looked in the wrong place. It is written the way it should hold, so the
 * test fails while the application has the problem. A later check of the same expectation that did hold only records the
 * wrong result, so it is left out: it would fail once the problem is fixed.
 *
 * `serverFailed` says that the server failed to answer something in the run too, or that Appwalk staged such a failure.
 * Then the test cannot ask for a page without one.
 */
export function checkStatements(
  entry: EvidenceEntry,
  earlier: readonly EvidenceEntry[],
  problemChecks: ProblemChecks,
  {
    numbersMayChange = false,
    change,
    serverFailed = false,
  }: { numbersMayChange?: boolean; change?: string; serverFailed?: boolean } = {},
): string[] {
  const observation = validateCodegenExpectation(entry.result?.expectation);
  if (!observation) return [];
  // A check that did not hold says what is right, numbers included.
  const statement =
    change ??
    (numbersMayChange && observation.status === 'met' ? numberlessStatement(observation) : null) ??
    expectationToStatement(observation, framesOfLastKey(earlier));
  if (!statement) return [];
  if (observation.status === 'violated') {
    if (!problemChecks?.has(entry)) return [];
    const pageLoaded = holdsBeforeLoading(observation)
      ? [PAGE_LOADED_STATEMENT, ...(serverFailed ? [] : [SERVER_ANSWERED_STATEMENT])]
      : [];
    return [...pageLoaded, PROBLEM_CHECK_COMMENT, statement];
  }
  const showsWrongResult = earlier.some(
    (other) =>
      problemChecks?.has(other) && other.result?.expectation?.expectationIndex === observation.expectationIndex,
  );
  return showsWrongResult ? [] : [statement];
}

/**
 * Whether a check says something only once the page has settled. A measurement is taken of whatever is there, so right
 * after an action it holds on a page whose styles are still to come. And what a problem gets wrong is often right for a
 * moment, as a list with the first of two doubled entries. What should be gone is not there either until a page has loaded
 * its data. The run looks at a settled page, so its test has to as well.
 */
export function needsSettledPage(entry: EvidenceEntry, problemChecks: ProblemChecks): boolean {
  const observation = validateCodegenExpectation(entry.result?.expectation);
  if (!observation) return false;
  return isMeasured(observation.assertion) || holdsBeforeLoading(observation) || Boolean(problemChecks?.has(entry));
}

/**
 * Whether a step leaves the page right after one that may still be saving something there. The browser drops what the
 * page has not sent yet, so the test would look for a change that was never made. The run waits after every step, and the
 * test does after one that opened a page.
 */
export function cutsOffAnswers(toolCalls: readonly EvidenceEntry[], index: number): boolean {
  if (!leavesDocument(toolCalls[index]!.toolCall!.name)) return false;
  const before = toolCalls.slice(0, index).findLast(({ toolCall }) => !onlyChecks(toolCall!.name));
  return before !== undefined && !opensPage(before.toolCall!.name);
}

/** The checks to write after each step, both by their position: after the step itself, but for `appeared` after the action
 * that brought the element up when it was gone again by the time of the check. */
export function checksByPosition(toolCalls: readonly EvidenceEntry[]): Map<number, number[]> {
  const actions = toolCalls.flatMap(({ toolCall }, index) => (toolCall!.name === 'verifyExpectation' ? [] : [index]));
  const positions = new Map<number, number[]>();
  toolCalls.forEach(({ result }, index) => {
    const { assertion, shownAfter } = result?.expectation ?? {};
    const at = (assertion === 'appeared' && shownAfter ? actions[shownAfter - 1] : undefined) ?? index;
    positions.set(at, [...(positions.get(at) ?? []), index]);
  });
  return positions;
}

/** What the test of a flow should do, or undefined when the flow reports a problem that none of its checks shows: its test
 * would pass with the problem there, so there is none. */
export function expectedResultOf(flow: FlowEntries): ExpectedTestResult | undefined {
  const problemChecks = problemChecksIn(flow.entries, flow);
  if (!problemChecks) return 'pass';
  const showsProblem = [...problemChecks].some((entry) => checkStatements(entry, [], problemChecks).length > 0);
  return showsProblem ? 'fail' : undefined;
}

/** The iframes the last key before a check was pressed in. */
function framesOfLastKey(earlier: readonly EvidenceEntry[]): string[] {
  const key = earlier.findLast(({ toolCall, error }) => toolCall?.name === 'pressKey' && !error);
  return framesOfLocator(String(key?.toolCall?.input.locator ?? ''));
}

/** Asks for the keyboard focus the way `hasKeyboardFocus` does. */
function focusSubject(keyFrames: readonly string[]): string {
  if (keyFrames.length === 0) return `expect.poll(() => page.evaluate(${HAS_KEYBOARD_FOCUS_NAME}))`;
  const questions = focusHolders(keyFrames).map(
    (locator) => `(await ${toLocatorExpression(locator)}.evaluateAll(${HAS_KEYBOARD_FOCUS_NAME}))`,
  );
  return `expect.poll(async () => ${questions.join(' || ')})`;
}

function expectationToStatement(observation: ExpectationObservation, keyFrames: readonly string[]): string | null {
  if (observation.assertion === 'unknown') return null;
  const matcher = EXPECTATION_MATCHERS[observation.assertion];
  const { value, expectedCount } = observation;
  let subject: string;
  if (matcher.subject === 'file') subject = 'expect(downloads.newest())';
  else if (matcher.subject === 'page') subject = 'expect(page)';
  else if (matcher.subject === 'width') subject = `expect.poll(() => page.evaluate(${PAGE_FITS_WIDTH_NAME}))`;
  else if (matcher.subject === 'focus') subject = focusSubject(keyFrames);
  else if (matcher.subject === 'dialog') subject = 'expect.poll(() => dialogs.said())';
  else if (!observation.locator) return null;
  else if (matcher.subject === 'display')
    subject = `expect.poll(() => ${toLocatorExpression(observation.locator)}.evaluate(${DISPLAY_FAULTS_NAME}))`;
  else subject = `expect(${toLocatorExpression(observation.locator)})`;
  let argument: string;
  switch (matcher.argument) {
    case 'none':
      argument = '';
      break;
    case 'true':
      argument = 'true';
      break;
    case 'value':
      if (value === undefined) return null;
      argument = needsRoomForGaps(observation)
        ? `new RegExp('${escapeJsString(acrossElements(value))}')`
        : `'${escapeJsString(value)}'`;
      break;
    case 'count':
      if (expectedCount === undefined) return null;
      argument = String(expectedCount);
      break;
    case 'urlSubstring':
      if (value === undefined) return null;
      // A reference is resolved to the credential's value at run time, which a regular expression built here
      // would have to escape; a plain substring check of the URL needs no escaping and means the same.
      if (findCredentialReferences(value).length > 0) {
        return `await expect.poll(() => page.url()).toContain('${escapeJsString(value)}');`;
      }
      argument = `new RegExp('${escapeJsString(escapeRegExp(value))}')`;
      break;
  }
  const statement = `${subject}${matcher.negated ? '.not' : ''}.${matcher.matcher}(${argument});`;
  if (matcher.subject !== 'file') return `await ${statement}`;
  // That the newest file leaves the text out says something only while an earlier one has it, in the test as in the run.
  const showsInEarlier = matcher.negated && observation.status === 'met';
  return showsInEarlier ? `expect(downloads.earlierOfSameType()).toContain(${argument}); ${statement}` : statement;
}

/**
 * Whether a text is looked for with its spaces optional: when the run found it only that way, or did not find it. The
 * application may show the right text over several elements once the problem is fixed, and the test has to pass then. A
 * reference to a credential is only resolved in a plain text.
 */
function needsRoomForGaps({
  assertion,
  status,
  value = '',
  acrossElements: foundAcross,
}: ExpectationObservation): boolean {
  if (assertion !== 'containsText' || !/\s/.test(value.trim()) || findCredentialReferences(value).length > 0)
    return false;
  return status === 'violated' || foundAcross === true;
}

function numberlessStatement(observation: ExpectationObservation): string | null {
  const check = withoutNumbers(observation);
  if (!check) return null;
  const subject = `expect(${toLocatorExpression(check.locator)})`;
  return check.pattern === undefined
    ? `await ${subject}.not.toHaveCount(0);`
    : `await ${subject}.toContainText(new RegExp('${escapeJsString(check.pattern)}'));`;
}

function validateCodegenExpectation(value: unknown): ExpectationObservation | null {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Cannot generate expectation: expected an object.');
  }

  const observation = value as Record<string, unknown>;
  if (observation.status !== 'met' && observation.status !== 'violated') return null;

  if (!EXPECTATION_ASSERTIONS.some((assertion) => assertion === observation.assertion)) {
    throw new Error('Cannot generate expectation: assertion is invalid.');
  }
  if (observation.locator !== undefined && typeof observation.locator !== 'string') {
    throw new Error('Cannot generate expectation: locator must be a string.');
  }
  if (observation.value !== undefined && typeof observation.value !== 'string') {
    throw new Error('Cannot generate expectation: value must be a string.');
  }
  if (
    observation.expectedCount !== undefined &&
    (typeof observation.expectedCount !== 'number' ||
      !Number.isSafeInteger(observation.expectedCount) ||
      observation.expectedCount < 0)
  ) {
    throw new Error('Cannot generate expectation: expectedCount must be a non-negative safe integer.');
  }
  return observation as unknown as ExpectationObservation;
}
