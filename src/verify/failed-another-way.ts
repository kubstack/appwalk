import { EXPECTATION_MATCHERS } from '../expectation-matchers.js';
import type { ExpectationAssertion, ExpectationObservation } from '../types.js';

/**
 * Why a check that failed while exploring and failed again in the replay does not show the same problem there, or
 * nothing when it may. A check that fails twice counts as the same failure, whatever texts and times are on the page,
 * unless the replay proves that something else was the reason.
 */
export function failedAnotherWay(
  explored: ExpectationObservation,
  replayed: ExpectationObservation | undefined,
): string | undefined {
  if (explored.status !== 'violated' || replayed?.status !== 'violated') return undefined;
  return refusedPage(explored, replayed) ?? missingElement(explored, replayed) ?? rightChange(explored, replayed);
}

function refusedPage({ found: before }: ExpectationObservation, { found: now }: ExpectationObservation) {
  if (now?.pageStatus === undefined || before?.pageStatus !== undefined) return undefined;
  return `The replay did not get to see the same page: the server answered it with HTTP ${now.pageStatus}.`;
}

function missingElement(
  { assertion, locator, found: before }: ExpectationObservation,
  replayed: ExpectationObservation,
) {
  if (!asksAboutState(assertion) || !before?.matched || replayed.found?.matched !== 0) return undefined;
  return `The check failed in the replay for another reason: ${locator} was on the page while exploring, and in the replay it was not there at all.`;
}

/** Whether a check asks what an element that is there is like. One that is not there leaves that open. */
function asksAboutState(assertion: ExpectationAssertion): boolean {
  if (assertion === 'unknown') return false;
  const { oneElement, matcher } = EXPECTATION_MATCHERS[assertion];
  return oneElement && matcher !== 'toBeVisible';
}

/**
 * What the exploration saved is still there in the replay, so a total can be wrong only because of that. Then the
 * change tells: when the replay changed the count by exactly as many as was expected, the application was right.
 */
function rightChange(
  { assertion, locator, expectedCount = 0, found: before }: ExpectationObservation,
  { found: now }: ExpectationObservation,
) {
  if (assertion !== 'count' || before?.matchedAtFirst === undefined || now?.matchedAtFirst === undefined)
    return undefined;
  const expectedChange = expectedCount - before.matchedAtFirst;
  if (expectedChange === 0 || now.matched !== now.matchedAtFirst + expectedChange) return undefined;
  return `The replay did not show the problem again: the count of ${locator} went from ${now.matchedAtFirst} to ${now.matched}, which is the expected change. While exploring it went from ${before.matchedAtFirst} to ${before.matched}, and ${expectedCount} was expected.`;
}
