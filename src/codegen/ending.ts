import { onlyChecks } from '../agent/steps.js';
import { successLines } from '../agent/success.js';
import { firstHeadingName, treeLineText } from '../browser/aria-snapshot.js';
import { frameOfBrowserMessage, showsBrowserMessage } from '../browser/browser-message.js';
import { treesOf, usedFramesOf, withOnlyFrames } from '../browser/frame-sections.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { isMeasured } from '../expectation-matchers.js';
import { inFrames } from '../locator-syntax.js';
import { escapeRegExp } from '../regexp.js';
import { containsRedactedValue } from '../security/redaction.js';
import type { StepResult } from '../types.js';
import { textWithAnyNumbers, withAnyNumbers } from './changing-numbers.js';
import { checkStatements, type ProblemChecks } from './checks.js';
import { escapeJsString, toLocatorExpression } from './locator.js';

/**
 * The check a test ends with: how the flow ended, when none of its own checks says it. The check that shows a problem is
 * what a test of that problem is about. How the flow ended was seen with the problem there, so it may be part of it, and
 * a test that also asked for that could fail for another reason or after the problem is fixed.
 */
export function endingAssertion(
  entries: EvidenceEntry[],
  toolCalls: EvidenceEntry[],
  problemChecks: ProblemChecks,
): string | null {
  return (
    (problemChecks ? null : refusalAssertion(entries)) ??
    confirmationAssertion(entries) ??
    (checksItsEnd(toolCalls, problemChecks) ? null : lastPageAssertion(entries))
  );
}

/**
 * The confirmation the flow ended on: a line of the last page that reports a success and that the first page of the
 * flow did not have. It is the evidence the flow was verified on, so the test checks that, not a heading the page may
 * show before the action as well as after it. A frame counts when the flow used it.
 */
function newConfirmation(entries: EvidenceEntry[]): { text: string; frame?: string } | undefined {
  const withResult = entries.filter((entry) => entry.result);
  const last = withResult.at(-1)?.result;
  if (!last) return undefined;
  const usedFrames = usedFramesOf(withResult.map(({ result }) => result!));
  const treesIn = ({ snapshot }: StepResult) => treesOf(withOnlyFrames(snapshot, usedFrames));
  const earlier = new Set(
    withResult.length > 1
      ? treesIn(withResult[0]!.result!).flatMap(({ tree }) => tree.split('\n').map((line) => line.trim()))
      : [],
  );
  return treesIn(last)
    .flatMap(({ path, tree }) =>
      successLines(tree)
        .filter((line) => !earlier.has(line))
        .map((line) => ({ text: treeLineText(line) ?? '', frame: path })),
    )
    .find(({ text }) => text !== '' && !containsRedactedValue(text));
}

/** Whether the test already checks how the flow ended with a check of the flow itself, one after its last action. That
 * a page fits the screen, how an element is shown, or that one was there for a while, says nothing about it. */
function checksItsEnd(toolCalls: EvidenceEntry[], problemChecks: ProblemChecks): boolean {
  const lastAction = toolCalls.findLastIndex(({ toolCall }) => !onlyChecks(toolCall!.name));
  return toolCalls.some(
    (entry, index) =>
      index > lastAction &&
      !isMeasured(entry.result?.expectation?.assertion) &&
      entry.result?.expectation?.shownAfter === undefined &&
      checkStatements(entry, toolCalls.slice(0, index), problemChecks).length > 0,
  );
}

/** For a flow that ended with the browser refusing a form: it leaves the focus in the field it refused. The words of its
 * message depend on the browser and its language. */
function refusalAssertion(entries: EvidenceEntry[]): string | null {
  const last = entries.findLast((entry) => entry.result)?.result;
  if (!last || !showsBrowserMessage(last.snapshot)) return null;
  const refused = inFrames(frameOfBrowserMessage(last.snapshot) ?? '', ':focus:invalid');
  return `await expect(${toLocatorExpression(refused)}).toHaveCount(1);`;
}

function confirmationAssertion(entries: EvidenceEntry[]): string | null {
  const confirmation = newConfirmation(entries);
  if (!confirmation) return null;
  const body = toLocatorExpression(inFrames(confirmation.frame ?? '', 'body'));
  return `await expect(${body}).toContainText(new RegExp('${escapeJsString(textWithAnyNumbers(confirmation.text))}'));`;
}

/** Where the flow ended, for a test that says nothing else about it: the heading of the last page, else its address. */
function lastPageAssertion(entries: EvidenceEntry[]): string | null {
  const lastWithResult = [...entries].reverse().find((e) => e.result);
  if (!lastWithResult?.result) return null;

  const headingText = firstHeadingName(lastWithResult.result.snapshot);
  // A heading that names the signed-in user is recorded with that name blanked, which the real page never shows.
  if (headingText !== undefined && !containsRedactedValue(headingText)) {
    // exact: true matters here specifically: getByRole's default name match is a case-insensitive
    // substring, and this heading text is often the literal search keyword just typed — which is
    // then guaranteed to also appear inside every individual result's own title on that same page,
    // turning a plain substring match into a strict-mode violation (resolves to multiple elements).
    // A number in the heading is often the record the flow just created ("Order #1008"), which is another number on
    // the next run; the whole name is still matched, as exact: true does.
    if (/\d/.test(headingText)) {
      return `await expect(page.getByRole('heading', { name: new RegExp('^${escapeJsString(withAnyNumbers(headingText))}$') })).toBeVisible();`;
    }
    return `await expect(page.getByRole('heading', { name: '${escapeJsString(headingText)}', exact: true })).toBeVisible();`;
  }

  // Match origin+pathname only, not the full URL: many sites encode a search timestamp or other
  // request-specific state into the query string, so an exact-URL assertion recorded at discovery
  // time is guaranteed to fail on every later replay even though the flow still lands on the right page.
  // Numbers in the path are generalised like those in a confirmation (/orders/1008 is another order next run); the
  // origin, with its port, is kept as it is.
  const finalUrl = lastWithResult.result.url;
  let matchPattern = escapeRegExp(finalUrl);
  try {
    const parsed = new URL(finalUrl);
    matchPattern = escapeRegExp(parsed.origin) + withAnyNumbers(parsed.pathname);
  } catch {
    // Keep the full string if it doesn't parse as a URL.
  }
  return `await expect(page).toHaveURL(new RegExp('^${escapeJsString(matchPattern)}(?:[?#]|$)'));`;
}
