import type { Locator, Page } from 'playwright';
import { expect } from 'playwright/test';
import * as actions from '../browser/actions.js';
import { observeBrokenPage } from '../browser/broken-page.js';
import { ACTION_TIMEOUT_MS } from '../browser/actions.js';
import { describeDialogs, watchDialogs } from '../browser/dialog.js';
import { FILE_WINDOW_NOTE, watchFileWindows } from '../browser/file-window.js';
import { DISPLAY_FAULTS, displayFaultsOf, isDisplayFault } from '../browser/display-faults.js';
import { containsTextAcrossElements, textsOf } from '../browser/element-text.js';
import { observedFramePath } from '../browser/embedded-frames.js';
import { forgetKey, framesOfLastKey, hasKeyboardFocus, whyNoFocusToKeep } from '../browser/keyboard-focus.js';
import { pageFitsWidth } from '../browser/page-width.js';
import { pageErrorStatus } from '../browser/server-error.js';
import { toStepResult } from '../browser/snapshot.js';
import { resolveLocator } from '../browser/locator.js';
import type { ToolCall } from '../providers/provider.js';
import type {
  BrowserDialog,
  ExpectationAssertion,
  ExpectationObservation,
  FailedCheckFindings,
  StepResult,
} from '../types.js';
import type { SafetyRequestOptions } from '../safety/guard.js';
import type { UploadInputPolicy } from '../security/upload-inputs.js';
import { entersData } from './entering.js';
import { actionDescription } from './loop-helpers.js';
import { assertEntryAllowed, assertOriginAllowed } from '../safety/origin-policy.js';
import { checkDownloadedFile } from './file-check.js';
import {
  downloadedFiles,
  firstShown,
  markLocatorSeen,
  rememberAction,
  rememberFile,
  rememberPage,
  wasLocatorSeen,
} from './locator-presence.js';
import { defaultRedactor } from '../security/redaction.js';
import { framePathText, framesOfLocator, locatorAcrossElements } from '../locator-syntax.js';
import { EXPECTATION_MATCHERS, type ExpectationMatcher } from '../expectation-matchers.js';
import { escapeRegExp } from '../regexp.js';
import { numbersAtFirst, repeatChange, saysNumbers, type ExploredCheck } from './number-change.js';
import { onlyChecks, preparesNextStep, unknownStep, type StepName } from './steps.js';
import { validateToolInput } from './validation.js';
import { TOOL_DEFINITIONS } from './tool-definitions.js';

export { TOOL_DEFINITIONS };

/** `activePage` is set only by actions that replace the browser's active page (a new tab, a
 * reopened browser) — the caller (agent loop, replay) must switch to it for subsequent actions. */
export interface ToolCallResult extends StepResult {
  activePage?: Page;
}

/** Everything a tool call needs from the run around it — policies and browser services, none of which are
 * part of the call itself. Kept as one object so adding a service does not lengthen every call signature. */
export interface ToolRuntime {
  /** The request safety policy, enforced by the browser guard and applied explicitly to direct `apiRequest` calls. */
  safety?: SafetyRequestOptions;
  /** Called immediately before and after `reopenBrowser` replaces the browser context. */
  browserRestartHooks?: actions.BrowserRestartHooks;
  /** Creates and prepares replacement contexts/pages. Required by the tab and browser-restart tools. */
  browserLifecycle?: actions.BrowserLifecycle;
  /** The files `uploadFile` may send. Required by `uploadFile`. */
  uploadInputs?: UploadInputPolicy;
  /** How long a check waits for its condition, if not as long as an action. */
  checkTimeoutMs?: number;
  /** What the check found while exploring, when a replay repeats it. */
  exploredCheck?: ExploredCheck;
}

/** One expectation to evaluate against the page as it is. */
export interface ExpectationCheck {
  expectationIndex: number;
  assertion: ExpectationAssertion;
  locator?: string;
  value?: string;
  expectedCount?: number;
}

export type CheckOutcome = Pick<
  ExpectationObservation,
  'status' | 'detail' | 'matchedText' | 'acrossElements' | 'shownAfter'
>;

/** Why a check cannot be evaluated as given, or undefined when it has what its assertion needs. */
function incompleteCheck(check: ExpectationCheck, matcher: ExpectationMatcher): string | undefined {
  const { assertion, locator, value, expectedCount } = check;
  if (matcher.argument === 'count') {
    if (expectedCount === undefined || !Number.isSafeInteger(expectedCount) || expectedCount < 0) {
      return 'The count check needs a non-negative integer expectedCount.';
    }
  }
  const needsLocator = matcher.subject === 'locator' || matcher.subject === 'display';
  if (needsLocator && !locator) {
    return matcher.argument === 'value'
      ? `The ${assertion} check needs both a locator and a value.`
      : `The ${assertion} check needs a locator.`;
  }
  if (matcher.argument === 'value' || matcher.argument === 'urlSubstring') {
    if (value === undefined) {
      return needsLocator
        ? `The ${assertion} check needs both a locator and a value.`
        : `The ${assertion} check needs a value.`;
    }
    if (matcher.subject === 'display' && !isDisplayFault(value)) {
      return `The ${assertion} check needs the name of a fault as its value: ${DISPLAY_FAULTS.join(', ')}.`;
    }
    // Every text and URL contains the empty string; an exact value or URL may legitimately be empty.
    if (value === '' && assertion === 'containsText') {
      return 'The containsText check was given an empty value, which every text contains, so it proves nothing.';
    }
    if (value === '' && assertion === 'dialogSaid') {
      return 'The dialogSaid check was given an empty value, so it does not say what to look for.';
    }
    if (value === '' && matcher.subject === 'file') {
      return `The ${assertion} check was given an empty value, which every file contains, so it proves nothing.`;
    }
    if (value === '' && assertion === 'urlContains') {
      return 'The urlContains check was given an empty value, which every URL contains, so it proves nothing.';
    }
  }
  return undefined;
}

function matcherArguments(check: ExpectationCheck, matcher: ExpectationMatcher): unknown[] {
  switch (matcher.argument) {
    case 'none':
      return [];
    case 'true':
      return [true];
    case 'value':
      return [check.value];
    case 'count':
      return [check.expectedCount];
    case 'urlSubstring':
      return [new RegExp(escapeRegExp(check.value!))];
  }
}

function outcomeDetail(check: ExpectationCheck, met: boolean, received: unknown): string {
  const { assertion, locator, expectedCount } = check;
  switch (assertion) {
    case 'containsText':
      return met
        ? `Locator ${locator} contains the expected text.`
        : `Locator ${locator} does not contain the expected text.`;
    case 'value':
      return met
        ? `Locator ${locator} has the expected value.`
        : `Locator ${locator} does not have the expected value.`;
    case 'urlContains':
    case 'urlEquals':
      return met ? `Current URL satisfies ${assertion}.` : `Current URL does not satisfy ${assertion}.`;
    case 'count':
      return met
        ? `Locator count is ${expectedCount}.`
        : `Locator count is ${String(received)}, expected ${expectedCount}.`;
    case 'fitsWidth':
      return met
        ? 'The page fits the width of the screen.'
        : 'The page does not fit the width of the screen: it scrolls sideways or cuts off a text.';
    case 'keepsFocus':
      return met
        ? 'An element has the keyboard focus.'
        : 'The last key left the keyboard focus on no element, so the next one starts from the top of the page.';
    case 'dialogSaid':
      return met
        ? 'A browser dialog of this flow said the expected text.'
        : `No browser dialog of this flow said the expected text. ${received ? `They said: ${JSON.stringify(received)}.` : 'There was none.'}`;
    case 'lacksFault':
      return met
        ? `Locator ${locator} is shown without the fault ${check.value}.${received ? ` Something else is wrong with it: ${String(received)}.` : ''}`
        : `Locator ${locator} is shown with a fault: ${String(received)}.`;
    case 'appeared':
    case 'stayed':
      return `Locator ${locator} is ${met ? '' : 'not '}visible.`;
    default:
      return met ? `Locator ${locator} is ${assertion}.` : `Locator ${locator} is not ${assertion}.`;
  }
}

/** A Playwright assertion that ran and did not hold, as opposed to an error that kept it from running. */
function assertionFailure(error: unknown): { actual?: unknown; message?: unknown } | undefined {
  const matcherResult = (error as { matcherResult?: { actual?: unknown; message?: unknown } } | null)?.matcherResult;
  return matcherResult && typeof matcherResult === 'object' ? matcherResult : undefined;
}

/** Why the element cannot answer this kind of assertion (a select asked whether it is checked), when Playwright
 * says so: it then names an `Error:` in the failure instead of what it received. It names one too when the locator
 * matched nothing, which is a check not met, so this is only asked about a locator that matches an element. */
function inapplicableReason(failure: { message?: unknown }): string | undefined {
  return typeof failure.message === 'string' ? /^Error: (.+)$/m.exec(failure.message)?.[1]?.trim() : undefined;
}

const MAX_MATCHED_TEXTS = 20;
const MAX_MATCHED_TEXT_CHARS = 500;

/** What the elements of a check say. Only a note on the check, so an element that is already gone leaves it out. */
async function textOf(locator: Locator, count: number): Promise<string[] | undefined> {
  if (count > MAX_MATCHED_TEXTS) return undefined;
  const texts = await textsOf(locator).catch(() => undefined);
  return texts?.map((text) => text.slice(0, MAX_MATCHED_TEXT_CHARS));
}

/** How to take one reading of what a check measures, or nothing when Playwright has an assertion for the check. */
function measurementOf(
  page: Page,
  locator: Locator | undefined,
  { subject }: ExpectationMatcher,
): ((timeoutMs: number) => Promise<unknown>) | undefined {
  switch (subject) {
    case 'width':
      return () => pageFitsWidth(page);
    case 'focus':
      return () => hasKeyboardFocus(page, framesOfLastKey(page));
    case 'dialog':
      return () => Promise.resolve(watchDialogs(page.context()).said());
    case 'display':
      return (timeoutMs) => displayFaultsOf(locator!, timeoutMs);
    case 'file':
    case 'page':
    case 'locator':
      return undefined;
  }
}

/** Runs the matcher of a check on its target and throws when it does not hold. The matcher is named by the shared table;
 * page, locator and value assertions have different method sets, so the call goes through a plain function type. */
async function assertMatcher(
  target: { not: unknown },
  check: ExpectationCheck,
  matcher: ExpectationMatcher,
  options?: { timeout: number },
): Promise<void> {
  const assertion = (matcher.negated ? target.not : target) as Record<string, (...args: unknown[]) => unknown>;
  await assertion[matcher.matcher]!(...matcherArguments(check, matcher), ...(options ? [options] : []));
}

/** Whether the matcher of a check holds on its target. An error that kept it from running is thrown. */
async function holds(target: { not: unknown }, check: ExpectationCheck, matcher: ExpectationMatcher): Promise<boolean> {
  try {
    await assertMatcher(target, check, matcher);
    return true;
  } catch (error) {
    if (!assertionFailure(error)) throw error;
    return false;
  }
}

/**
 * What an element that is not there now, but was visible earlier in the flow, says about a check that it is there; nothing
 * when it never was, or when the check is about something else. Whether it was meant to go away, as a progress message
 * is, or got lost, as an item of a cart, is not Appwalk's to guess: `appeared` and `stayed` say which.
 */
async function outcomeOfGone(
  page: Page,
  { assertion, locator, value }: ExpectationCheck,
): Promise<CheckOutcome | undefined> {
  if (!locator || !['visible', 'containsText', 'stayed'].includes(assertion)) return undefined;
  const text = assertion === 'containsText' ? value : undefined;
  const earlier = await firstShown(page, locator, { text });
  if (assertion === 'stayed') {
    return earlier
      ? {
          status: 'violated',
          detail: `Locator ${locator} was visible earlier in this flow and is gone.`,
          shownAfter: earlier.after,
        }
      : {
          status: 'unknown',
          detail: `Locator ${locator} was not visible at any point in this flow, so it could not stay. Check with visible whether it is there.`,
        };
  }
  if (!earlier) return undefined;
  const named = text === undefined ? '' : ', with a locator that names the text';
  return {
    status: 'unknown',
    detail: `Locator ${locator} was visible${text === undefined ? '' : ' with the expected text'} earlier in this flow and is gone, which alone does not show whether something is wrong. If it is meant to be shown only for a while, check it with appeared${named}. If it should still be there, check it with stayed${named}.`,
    shownAfter: earlier.after,
  };
}

/** The outcome of `appeared` for an element that is no longer visible, or nothing when no action brought it up. */
async function outcomeOfAppeared(page: Page, locator: string): Promise<CheckOutcome | undefined> {
  const earlier = await firstShown(page, locator, { fromAction: 1 });
  return (
    earlier && {
      status: 'met',
      detail: `Locator ${locator} was visible earlier in this flow.`,
      matchedText: earlier.texts.map((text) => text.slice(0, MAX_MATCHED_TEXT_CHARS)),
      shownAfter: earlier.after,
    }
  );
}

/** Whether the page shows the text of a `text="..."` locator that matches nothing, spread over several elements. */
async function isShownAcrossElements(page: Page, locator: string): Promise<boolean> {
  const spread = locatorAcrossElements(locator);
  return spread !== undefined && (await resolveLocator(page, spread).filter({ visible: true }).count()) > 0;
}

async function evaluateCheck(
  page: Page,
  check: ExpectationCheck,
  timeoutMs: number,
  { usesEarlierPages, explored }: { usesEarlierPages: boolean; explored?: ExploredCheck },
): Promise<CheckOutcome | undefined> {
  const { assertion, locator: locatorInput, expectedCount } = check;
  const locator = locatorInput ? resolveLocator(page, locatorInput) : undefined;
  // Counts what the locator matches now, and remembers it as seen when that is anything. The element may first
  // appear while an assertion waits for it, so it is counted again once the assertion has decided.
  const countNow = async (): Promise<number> => {
    const count = locator ? await locator.count() : 0;
    if (locatorInput && count > 0) markLocatorSeen(page, locatorInput);
    return count;
  };
  // Counting also rejects a locator that is not valid syntax, before any assertion waits on it.
  const matched = await countNow();
  if (assertion === 'unknown') return undefined;

  const matcher = EXPECTATION_MATCHERS[assertion];
  const incomplete = incompleteCheck(check, matcher);
  if (incomplete) return { status: 'unknown', detail: incomplete };

  if (matcher.subject === 'file') return checkDownloadedFile(downloadedFiles(page), check.value!, matcher);

  const noFocusToKeep = matcher.subject === 'focus' ? await whyNoFocusToKeep(page) : undefined;
  if (noFocusToKeep) return { status: 'unknown', detail: noFocusToKeep };

  const isAbsenceCheck = assertion === 'hidden' || (assertion === 'count' && expectedCount === 0);
  // A check that failed while exploring found there what should not be there, so its locator is known to match it. Once
  // the problem is repaired, it is on no page any more.
  const wasThere = explored?.status === 'violated';
  if (usesEarlierPages && isAbsenceCheck && !wasThere && !(await wasLocatorSeen(page, locatorInput!))) {
    return {
      status: 'unknown',
      detail: `Locator ${locatorInput} matched nothing at any point in this flow, so its absence does not show that anything went away. Check that it is present before the action that should remove it, then check it again afterwards.`,
    };
  }
  if (matcher.oneElement && matched > 1) {
    return {
      status: 'unknown',
      detail: `Locator ${locatorInput} matched ${matched} elements, so the check cannot tell which one it is about, and the generated test would fail on it. Narrow it to one element (an id, a role with its name, or nth=).`,
    };
  }

  if (assertion === 'appeared' && !(await locator!.isVisible())) {
    const appeared = await outcomeOfAppeared(page, locatorInput!);
    if (appeared) return appeared;
  }

  // A Playwright timeout of 0 means no limit; the shortest real one still reads the page once.
  const timeout = Math.max(1, timeoutMs);
  const metOutcome = async (received?: unknown): Promise<CheckOutcome> => {
    const present = await countNow();
    const matchedText = locator && present > 0 ? await textOf(locator, present) : undefined;
    return {
      status: 'met',
      detail: outcomeDetail(check, true, received),
      ...(matchedText ? { matchedText } : {}),
    };
  };

  const measure = measurementOf(page, locator, matcher);
  if (measure) {
    let latest: unknown;
    const poll = expect.poll(async () => (latest = await measure(timeout)), { timeout });
    if (await holds(poll, check, matcher).catch(() => false)) return metOutcome(latest);
    if (locator && (await countNow()) === 0)
      return { status: 'unknown', detail: `Locator ${locatorInput} matched nothing, so there is nothing to measure.` };
    // The wait also ends when the page was too slow to be measured in time, which says nothing about what is on it. So
    // one more reading decides, and is given the time it needs.
    const reading = await measure(ACTION_TIMEOUT_MS);
    if (await holds(expect(reading), check, matcher)) return metOutcome(reading);
    return { status: 'violated', detail: outcomeDetail(check, false, reading) };
  }

  try {
    await assertMatcher(matcher.subject === 'page' ? expect(page) : expect(locator!), check, matcher, { timeout });
    return await metOutcome();
  } catch (error) {
    const failure = assertionFailure(error);
    if (!failure) throw error;
    if (assertion === 'containsText' && (await containsTextAcrossElements(locator!, check.value!))) {
      return { ...(await metOutcome()), acrossElements: true };
    }
    const present = await countNow();
    const inapplicable = present > 0 ? inapplicableReason(failure) : undefined;
    if (inapplicable) {
      return {
        status: 'unknown',
        detail: `Locator ${locatorInput} cannot be checked this way: ${inapplicable}. Choose a kind of check that fits this element.`,
      };
    }
    // An element that is there with another text is wrong now, whatever it said before.
    const gone = usesEarlierPages && (present === 0 || assertion !== 'containsText');
    const goneOutcome = gone ? await outcomeOfGone(page, check) : undefined;
    if (goneOutcome) return goneOutcome;
    if (locatorInput && present === 0 && (await isShownAcrossElements(page, locatorInput))) {
      return {
        status: 'unknown',
        detail: `Locator ${locatorInput} matched nothing, but the page shows this text: it goes over several elements next to each other, and no single element says it. Check it with containsText, with the text as value and the element around it as locator.`,
      };
    }
    return { status: 'violated', detail: outcomeDetail(check, false, failure.actual) };
  }
}

/** What a replay needs to tell whether the check fails there the same way. Only a note on the check, so what cannot be
 * read is left out. */
async function findingsOfFailure(page: Page, { assertion, locator }: ExpectationCheck): Promise<FailedCheckFindings> {
  const read = <T>(reading: Promise<T | undefined>) => reading.catch(() => undefined);
  const pageStatus = await read(pageErrorStatus(page));
  const element = locator ? resolveLocator(page, locator) : undefined;
  const matched = element && (await read(element.count()));
  const said = element && matched === 1 ? await read(textInstead(element, assertion)) : undefined;
  return {
    ...(pageStatus === undefined ? {} : { pageStatus }),
    ...(matched === undefined ? {} : { matched }),
    ...(said === undefined ? {} : { said }),
  };
}

/** What an element says in place of the text or the value that a check looked for. A long one tells a person nothing. */
async function textInstead(element: Locator, assertion: ExpectationAssertion): Promise<string | undefined> {
  const options = { timeout: ACTION_TIMEOUT_MS };
  const text =
    assertion === 'containsText'
      ? (await element.innerText(options)).replace(/\s+/g, ' ').trim()
      : assertion === 'value'
        ? await element.inputValue(options)
        : undefined;
  return text !== undefined && text.length <= MAX_MATCHED_TEXT_CHARS ? text : undefined;
}

/**
 * Evaluates an expectation against the page and reports it as met, violated, or unknown. It runs the Playwright
 * assertion a generated test writes for the same check (`EXPECTATION_MATCHERS`), which waits up to `pollTimeoutMs`
 * for the condition, since the page may still be rendering; `0` reads the page once. The `verifyExpectation` tool
 * uses the default; replay calls this directly for its own checks, which are not recorded actions and must neither
 * clean up after them nor wait on them. `explored` is the check a replay repeats.
 */
export async function verifyExpectation(
  page: Page,
  check: ExpectationCheck,
  pollTimeoutMs: number = ACTION_TIMEOUT_MS,
  { usesEarlierPages = true, explored }: { usesEarlierPages?: boolean; explored?: ExploredCheck } = {},
): Promise<ToolCallResult> {
  const { expectationIndex, assertion, locator: locatorInput, value, expectedCount } = check;
  let status: ExpectationObservation['status'] = 'unknown';
  let detail = 'No reliable observable signal was supplied.';
  let notes: Partial<ExpectationObservation> = {};
  try {
    const first = usesEarlierPages ? await numbersAtFirst(page, check) : undefined;
    const asItIs = (timeoutMs: number) => evaluateCheck(page, check, timeoutMs, { usesEarlierPages, explored });
    const repeated =
      explored && (await repeatChange(page, check, { explored, first, timeoutMs: pollTimeoutMs }, () => asItIs(0)));
    const outcome = repeated ?? (await asItIs(pollTimeoutMs));
    if (outcome) ({ status, detail, ...notes } = outcome);
    // `containsText` also finds the 5 of "15 open", and then nothing is known about the number it names.
    const knowsNumbers = first && (status !== 'met' || notes.asChange || (await saysNumbers(page, check)));
    if (knowsNumbers) notes = { ...notes, numbersAtFirst: first };
  } catch (error) {
    status = 'unknown';
    detail = `Could not evaluate the signal: ${(error as Error).message}`;
  }

  const found = status === 'violated' ? await findingsOfFailure(page, check) : undefined;
  const result = await toStepResult(page);
  return {
    ...result,
    expectation: {
      expectationIndex,
      status,
      assertion,
      locator: locatorInput,
      value,
      expectedCount,
      ...notes,
      ...(found ? { found } : {}),
      detail,
    },
  };
}

const LOCATOR_INPUTS = ['locator', 'source', 'target'];

/** The iframe a call names, by the path the observation gives it, or nothing when it names none that is there. */
async function usedFrameOf(page: Page, input: Record<string, unknown>): Promise<string | undefined> {
  const locators = LOCATOR_INPUTS.map((key) => input[key]).filter((value) => typeof value === 'string');
  const frames = locators.map(framesOfLocator).find(({ length }) => length > 0);
  // A locator that is not valid is for the action itself to refuse.
  const path = frames && (await observedFramePath(page, frames).catch(() => undefined));
  return path && defaultRedactor.text(framePathText(path));
}

/**
 * Tracks every page that has ever been the active tab within one flow, keyed by a stable id assigned
 * in opening order ("tab-0" is the tab the flow started on). Only `openTab`/`switchTab` (Talia) read
 * or grow this; every other action ignores it. Callers that never use those two tools may omit it —
 * `openTab`/`switchTab` throw a clear error instead of silently misbehaving without one.
 */
export type TabRegistry = Map<string, Page>;

/**
 * A mutable box around the *currently active* TabRegistry. Registries are rebuilt per flow (loop.ts)
 * or created once per replay (replay.ts) — plain values that get reassigned or scoped inside those
 * functions. A popup can arrive asynchronously at any moment from a `page.on('popup')` listener that
 * was attached outside either function and has no way to observe a reassignment, so it needs a
 * long-lived handle whose `.tabs` field the owning function keeps pointed at whichever registry is
 * current, rather than a snapshot of the registry itself.
 */
export interface TabRegistryHandle {
  tabs: TabRegistry;
}

/** Discards what was prepared for an action once it is over, and tells of that and of the windows it met. */
async function finishAction(page: Page, name: string): Promise<{ dialogs: BrowserDialog[]; notes: string[] }> {
  const shown = watchDialogs(page.context()).takeNew();
  const notes = describeDialogs(shown);
  if (watchFileWindows(page.context()).takeClosed()) notes.push(FILE_WINDOW_NOTE);
  if (!preparesNextStep(name)) {
    const unused = await actions.clearUnusedTransientHandlers(page);
    if (unused.dialog)
      notes.push('No browser dialog opened during this action, so the answer prepared for it was discarded.');
    if (unused.routes > 0)
      notes.push(`${unused.routes} unused network simulation handler(s) were discarded after this action.`);
  }
  return { dialogs: shown.map(({ dialog }) => dialog), notes };
}

function withNotes(error: unknown, notes: readonly string[]): unknown {
  if (notes.length === 0) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new Error([message, ...notes].join(' '), { cause: error });
}

/**
 * Registering a popup into the tab registry (attachPopupDetection, orchestrate.ts) is invisible to
 * the model on its own — nothing about that registration reaches the text the model actually reads.
 * Diffing the registry's keys before and after each dispatched call surfaces it the same way openTab
 * already surfaces its own new tab, without needing every call site that mutates the registry outside
 * this function to also know how to phrase it. `openTab` is excluded since it already announces its
 * own result explicitly; duplicating that here would just repeat the same tab id twice.
 */
export async function executeToolCall(
  page: Page,
  call: ToolCall,
  tabs?: TabRegistry,
  runtime: ToolRuntime = {},
): Promise<ToolCallResult> {
  const definition = TOOL_DEFINITIONS.find((tool) => tool.name === call.name);
  if (!definition)
    throw new Error(`Unknown tool: ${call.name}. Use one of: ${TOOL_DEFINITIONS.map(({ name }) => name).join(', ')}.`);
  const dialogWatch = watchDialogs(page.context());
  watchFileWindows(page.context());
  let validatedInput: Record<string, unknown>;
  try {
    validatedInput = validateToolInput(definition, call.input);
  } catch (error) {
    throw withNotes(error, (await finishAction(page, call.name)).notes);
  }
  if (call.name !== 'verifyExpectation') await rememberPage(page);
  // Where a key left the focus can still be asked for after a step that only looks.
  if (!onlyChecks(call.name)) forgetKey(page);
  const framesBefore = await usedFrameOf(page, validatedInput);
  const tabsBefore = tabs ? new Set(tabs.keys()) : undefined;
  let result: ToolCallResult;
  try {
    result = await dispatchToolCall(page, { name: definition.name, input: validatedInput }, tabs, runtime);
  } catch (error) {
    // The action got through, and this is what it did. Nothing else can be asked of such a page.
    const broken = await observeBrokenPage(page, actionDescription(call.name, validatedInput));
    if (broken) return broken;
    throw withNotes(error, (await finishAction(page, call.name)).notes);
  }
  if (result.activePage) watchDialogs(result.activePage.context()).continueFrom(dialogWatch);
  const { dialogs, notes } = await finishAction(page, call.name);
  // The action may have closed the frame, or have waited for it.
  const usedFrame = framesBefore ?? (await usedFrameOf(page, validatedInput));
  result = {
    ...result,
    ...(usedFrame === undefined ? {} : { usedFrame }),
    snapshot: [result.snapshot, ...notes].join('\n\n'),
    ...(dialogs.length > 0 ? { dialogs } : {}),
  };
  if (call.name !== 'verifyExpectation') {
    // The action got through, so what it named was there.
    for (const key of LOCATOR_INPUTS) {
      const named = validatedInput[key];
      if (typeof named === 'string') markLocatorSeen(page, named);
    }
    await rememberAction(page, result.activePage ?? page);
  }
  if (tabs && tabsBefore && call.name !== 'openTab') {
    const newTabIds = [...tabs.keys()].filter((id) => !tabsBefore.has(id));
    if (newTabIds.length > 0) {
      const notes = newTabIds.map((id) => `${id} (${tabs.get(id)!.url()})`).join(', ');
      return {
        ...result,
        snapshot: `${result.snapshot}\n\nA new tab opened on its own during this action: ${notes}. Use switchTab to view it if relevant.`,
      };
    }
  }
  return result;
}

async function dispatchToolCall(
  page: Page,
  call: { name: StepName; input: Record<string, unknown> },
  tabs: TabRegistry | undefined,
  runtime: ToolRuntime,
): Promise<ToolCallResult> {
  const { safety, browserRestartHooks, browserLifecycle, uploadInputs, checkTimeoutMs } = runtime;
  const input = call.input;
  if (entersData(call)) assertEntryAllowed(safety?.originPolicy, page.url(), call.name);
  switch (call.name) {
    case 'navigate':
      assertOriginAllowed(safety?.originPolicy, input.url as string, 'navigate');
      return actions.navigate(page, input.url as string);
    case 'click':
      return actions.click(
        page,
        input.locator as string,
        input.button as actions.ClickButton | undefined,
        input.modifiers as actions.ClickModifier[] | undefined,
      );
    case 'doubleClick':
      return actions.doubleClick(
        page,
        input.locator as string,
        input.button as actions.ClickButton | undefined,
        input.modifiers as actions.ClickModifier[] | undefined,
      );
    case 'fill':
      return actions.fill(page, input.locator as string, input.value as string);
    case 'select':
      return actions.select(page, input.locator as string, input.value as string | string[]);
    case 'pressKey':
      return actions.pressKey(page, input.locator as string, input.key as string);
    case 'check':
      return actions.check(page, input.locator as string);
    case 'uncheck':
      return actions.uncheck(page, input.locator as string);
    case 'hover':
      return actions.hover(page, input.locator as string);
    case 'dragAndDrop':
      return actions.dragAndDrop(page, input.source as string, input.target as string);
    case 'goBack':
      return actions.goBack(page);
    case 'reload':
      return actions.reload(page);
    case 'clearCookie':
      return actions.clearCookie(page, input.name as string | undefined);
    case 'goForward':
      return actions.goForward(page);
    case 'openInNewTab':
      if (!browserLifecycle) throw new Error('openInNewTab: no browser lifecycle is configured for this run.');
      return actions.openInNewTab(page, browserLifecycle);
    case 'openTab': {
      if (!tabs) throw new Error('openTab: no tab registry available in this context.');
      if (!browserLifecycle) throw new Error('openTab: no browser lifecycle is configured for this run.');
      const result = await actions.openTab(page, browserLifecycle);
      const newId = `tab-${tabs.size}`;
      tabs.set(newId, result.activePage);
      const openIds = [...tabs.keys()].join(', ');
      return {
        ...result,
        snapshot: `${result.snapshot}\n\nOpened tab: ${newId}. Open tabs: ${openIds} (active: ${newId}).`,
      };
    }
    case 'switchTab': {
      if (!tabs) throw new Error('switchTab: no tab registry available in this context.');
      const tabId = input.tabId as string;
      const target = tabs.get(tabId);
      if (!target) {
        throw new Error(`switchTab: no open tab with id "${tabId}". Open tabs: ${[...tabs.keys()].join(', ')}`);
      }
      const result = await actions.switchTab(target);
      const openIds = [...tabs.keys()].join(', ');
      return {
        ...result,
        snapshot: `${result.snapshot}\n\nSwitched to tab: ${tabId}. Open tabs: ${openIds} (active: ${tabId}).`,
      };
    }
    case 'reopenBrowser':
      if (!browserLifecycle) throw new Error('reopenBrowser: no browser lifecycle is configured for this run.');
      return actions.reopenBrowser(page, browserLifecycle, browserRestartHooks);
    case 'scroll':
      return actions.scroll(page, input.locator as string | undefined);
    case 'setViewportSize':
      return actions.setViewportSize(page, input.width as number, input.height as number);
    case 'clearStorage':
      return actions.clearStorage(page, input.name as string | undefined);
    case 'uploadFile':
      if (!uploadInputs) throw new Error('uploadFile: no upload input directory is configured for this run.');
      return actions.uploadFile(page, input.locator as string, input.filePaths as string[], uploadInputs);
    case 'download':
      return actions.download(page, input.locator as string).then(({ file, ...result }) => {
        rememberFile(page, file);
        return result;
      });
    case 'handleDialog':
      watchDialogs(page.context()).prepare({
        accept: input.behavior === 'accept',
        text: input.text as string | undefined,
      });
      return toStepResult(page);
    case 'waitFor':
      return actions.waitFor(page, input.locator as string);
    case 'burst':
      return actions.burst(
        page,
        input.action as string,
        input.locator as string,
        input.count as number,
        input.key as string | undefined,
      );
    case 'simulateFailure':
      await actions.simulateFailure(page, input.urlPattern as string, input.mode as actions.FailureMode, safety);
      return toStepResult(page);
    case 'simulateLatency':
      await actions.simulateLatency(page, input.urlPattern as string, input.delayMs as number);
      return toStepResult(page);
    case 'setOffline':
      return actions.setOffline(page, input.offline as boolean);
    case 'apiRequest':
      assertOriginAllowed(safety?.originPolicy, input.url as string, 'apiRequest');
      return actions.apiRequest(
        page,
        input.method as 'GET' | 'HEAD',
        input.url as string,
        input.headers as Record<string, string> | undefined,
        safety,
      );
    case 'verifyExpectation':
      return verifyExpectation(
        page,
        {
          expectationIndex: input.expectationIndex as number,
          assertion: input.assertion as ExpectationAssertion,
          locator: input.locator as string | undefined,
          value: input.value as string | undefined,
          expectedCount: input.expectedCount as number | undefined,
        },
        checkTimeoutMs,
        { explored: runtime.exploredCheck },
      );
    case 'flowComplete':
      throw new Error('Unknown tool: flowComplete');
    default:
      return unknownStep(call.name);
  }
}
