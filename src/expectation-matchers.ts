import type { ExpectationAssertion } from './types.js';

/** What a matcher is given besides its subject: nothing, the check's value, its count, its value as a substring of the URL,
 * or that something is true. */
export type MatcherArgument = 'true' | 'none' | 'value' | 'count' | 'urlSubstring';

export interface ExpectationMatcher {
  /** The Playwright assertion target: the check's locator, or the page (for its URL), or what Playwright has no
   * assertion for and is measured: whether the page fits the width of the screen, whether an element has the keyboard focus,
   * the display faults of the locator's element, what the dialogs of the browser said, or the text of the files the flow
   * downloaded. */
  subject: 'locator' | 'page' | 'width' | 'focus' | 'display' | 'dialog' | 'file';
  /** Whether the matcher runs under `.not`. */
  negated: boolean;
  matcher:
    | 'toBeVisible'
    | 'toContainText'
    | 'toHaveValue'
    | 'toBeChecked'
    | 'toBeDisabled'
    | 'toBeEnabled'
    | 'toHaveCount'
    | 'toHaveURL'
    | 'toContain'
    | 'toBe';
  argument: MatcherArgument;
  /** Whether Playwright requires the locator to match exactly one element: all locator matchers except a count. */
  oneElement: boolean;
}

/**
 * The Playwright assertion behind each kind of expectation check. A check made during a run is evaluated with this
 * assertion and a generated test writes the same one, so both read an element's text, value and state by Playwright's
 * rules and a check that held in the run holds in the test.
 */
export const EXPECTATION_MATCHERS: Record<Exclude<ExpectationAssertion, 'unknown'>, ExpectationMatcher> = {
  visible: { subject: 'locator', negated: false, matcher: 'toBeVisible', argument: 'none', oneElement: true },
  // Decided by the pages the flow went through as well. A test makes this assertion at the moment the element was there.
  appeared: { subject: 'locator', negated: false, matcher: 'toBeVisible', argument: 'none', oneElement: true },
  stayed: { subject: 'locator', negated: false, matcher: 'toBeVisible', argument: 'none', oneElement: true },
  hidden: { subject: 'locator', negated: true, matcher: 'toBeVisible', argument: 'none', oneElement: true },
  // Read once more with optional spaces when it does not hold: see `containsTextAcrossElements`.
  containsText: { subject: 'locator', negated: false, matcher: 'toContainText', argument: 'value', oneElement: true },
  urlContains: { subject: 'page', negated: false, matcher: 'toHaveURL', argument: 'urlSubstring', oneElement: false },
  urlEquals: { subject: 'page', negated: false, matcher: 'toHaveURL', argument: 'value', oneElement: false },
  value: { subject: 'locator', negated: false, matcher: 'toHaveValue', argument: 'value', oneElement: true },
  checked: { subject: 'locator', negated: false, matcher: 'toBeChecked', argument: 'none', oneElement: true },
  unchecked: { subject: 'locator', negated: true, matcher: 'toBeChecked', argument: 'none', oneElement: true },
  disabled: { subject: 'locator', negated: false, matcher: 'toBeDisabled', argument: 'none', oneElement: true },
  enabled: { subject: 'locator', negated: false, matcher: 'toBeEnabled', argument: 'none', oneElement: true },
  count: { subject: 'locator', negated: false, matcher: 'toHaveCount', argument: 'count', oneElement: false },
  fitsWidth: { subject: 'width', negated: false, matcher: 'toBe', argument: 'true', oneElement: false },
  lacksFault: { subject: 'display', negated: true, matcher: 'toContain', argument: 'value', oneElement: true },
  keepsFocus: { subject: 'focus', negated: false, matcher: 'toBe', argument: 'true', oneElement: false },
  dialogSaid: { subject: 'dialog', negated: false, matcher: 'toContain', argument: 'value', oneElement: false },
  // Not found alone decides nothing, as a file can write a text another way: see `checkDownloadedFile`.
  fileContains: { subject: 'file', negated: false, matcher: 'toContain', argument: 'value', oneElement: false },
  fileLacks: { subject: 'file', negated: true, matcher: 'toContain', argument: 'value', oneElement: false },
};

/** Every kind of check, in the order the agent is told them. `unknown` is one that could not be decided. */
export const EXPECTATION_ASSERTIONS: readonly ExpectationAssertion[] = [
  ...(Object.keys(EXPECTATION_MATCHERS) as Array<keyof typeof EXPECTATION_MATCHERS>),
  'unknown',
];

/** Whether a check looks into a downloaded file and not at the page. */
export function isFileCheck(assertion: ExpectationAssertion | undefined): boolean {
  return assertion === 'fileContains' || assertion === 'fileLacks';
}

/** Whether a check that something is gone or switched off holds as well on a page that has not loaded its data yet. */
export function holdsBeforeLoading({
  assertion,
  expectedCount,
}: {
  assertion?: ExpectationAssertion;
  expectedCount?: number;
}): boolean {
  return assertion === 'hidden' || assertion === 'unchecked' || (assertion === 'count' && expectedCount === 0);
}

/** Whether a check is decided by a measurement and a fixed limit, so that its result does not depend on what the agent
 * chose to look for. */
export function isMeasured(assertion: ExpectationAssertion | undefined): boolean {
  if (assertion === undefined || assertion === 'unknown') return false;
  const { subject } = EXPECTATION_MATCHERS[assertion];
  return subject === 'width' || subject === 'focus' || subject === 'display';
}
