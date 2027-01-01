import { actionLabel } from '../agent/steps.js';
import type { ComparedCheck, RecheckedItem } from '../recheck/result.js';
import type { ExpectationObservation } from '../types.js';
import { ASSERTION_TEXT } from './html-report-check-view.js';
import { summarizeReason, targetInWords } from './html-report-format.js';

/** A line of what came of an item, such as "Now" and "not on the page". */
export interface Fact {
  label: string;
  text: string;
}

const quoted = (text: string): string => `“${text}”`;

/** What of an item a reader compares: what was looked for, what was there in the walk and what is there now. */
export function factsOf(item: RecheckedItem): Fact[] {
  const { check, failedStep, otherData, problem } = item;
  if (otherData) {
    return [
      { label: 'Then', text: quoted(otherData.explored) },
      { label: 'Now', text: quoted(otherData.replayed) },
    ];
  }
  return [
    ...(check ? factsOfCheck(check, problem !== undefined, failedStep !== undefined) : []),
    ...(failedStep
      ? [{ label: 'Now', text: `step ${failedStep.step} cannot be done: ${stepInWords(failedStep)}` }]
      : []),
  ];
}

function stepInWords({ action, target, error }: NonNullable<RecheckedItem['failedStep']>): string {
  const step = [actionLabel(action).toLowerCase(), target && targetInWords(target)].filter(Boolean).join(' ');
  // Playwright tells of the element it waited for, which the step has named already.
  const isMissing = /Timeout \d+ms exceeded|matched nothing|not found/i.test(error);
  return isMissing ? step : `${step} (${summarizeReason(error).split('\n')[0]})`;
}

function factsOfCheck({ then, now }: ComparedCheck, ofProblem: boolean, stopped: boolean): Fact[] {
  return [
    wantedBy(then, ofProblem),
    { label: 'Then', text: foundBy(then) },
    ...(now ? [{ label: 'Now', text: foundBy(now) }] : stopped ? [] : [{ label: 'Now', text: 'not reached' }]),
  ];
}

const SHOWS = new Set(['visible', 'appeared', 'stayed']);

function wantedBy({ assertion, locator, value, expectedCount }: ExpectationObservation, ofProblem: boolean): Fact {
  const label = ofProblem ? 'Should show' : 'Looked for';
  if (assertion === 'containsText' && value !== undefined) return { label, text: quoted(value) };
  if (SHOWS.has(assertion) && locator) return { label, text: targetInWords(locator) };
  const wanted = value ?? (expectedCount === undefined ? undefined : String(expectedCount));
  const parts = [locator && targetInWords(locator), ASSERTION_TEXT[assertion], wanted && quoted(wanted)];
  return { label: 'Checked', text: parts.filter(Boolean).join(' ') };
}

/** What a check found on the page. */
function foundBy({ assertion, status, value, expectedCount, found, asChange, detail }: ExpectationObservation): string {
  if (asChange) return detail;
  if (found?.said) return quoted(found.said);
  if (SHOWS.has(assertion) && status !== 'unknown') return status === 'met' ? 'on the page' : 'not on the page';
  if (assertion === 'hidden' && status !== 'unknown') return status === 'met' ? 'not on the page' : 'on the page';
  if (assertion === 'containsText' && status === 'met') return quoted(value ?? '');
  if (assertion === 'containsText' && status === 'violated') return 'not on the page';
  if (assertion === 'count' && status === 'met') return String(expectedCount);
  if (assertion === 'count' && found?.matched !== undefined) return String(found.matched);
  return status === 'met' ? 'it was so' : status === 'violated' ? 'it was not so' : summarizeReason(detail);
}
