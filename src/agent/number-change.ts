import type { Locator, Page } from 'playwright';
import { treeLineOf } from '../browser/aria-snapshot.js';
import { ACTION_TIMEOUT_MS } from '../browser/actions.js';
import { resolveLocator } from '../browser/locator.js';
import type { ExpectationObservation, NumbersAtFirst } from '../types.js';
import {
  changedBy,
  checkedNumbers,
  expectedChange,
  sameNumbers,
  toNumber,
  type CheckedNumbers,
} from '../verify/checked-numbers.js';
import { firstReading } from './locator-presence.js';

/** What a check says and what came of it while exploring, given to the replay of the check. */
export type ExploredCheck = Pick<
  ExpectationObservation,
  'status' | 'assertion' | 'locator' | 'value' | 'expectedCount' | 'numbersAtFirst'
>;

type Check = Pick<ExpectationObservation, 'assertion' | 'locator' | 'value' | 'expectedCount'>;
type Outcome = Pick<ExpectationObservation, 'status' | 'detail' | 'asChange'>;

const POLL_MS = 100;

/** The numbers that stand in the place of the checked ones, or undefined when no single element says them once. */
async function readNumbers(elements: Locator, { pattern, inName }: CheckedNumbers): Promise<number[] | undefined> {
  if (pattern === undefined) return [await elements.count()];
  if ((await elements.count()) !== 1) return undefined;
  const text = inName
    ? treeLineOf((await elements.ariaSnapshot({ timeout: ACTION_TIMEOUT_MS })).split('\n')[0]!)?.name
    : await elements.textContent({ timeout: ACTION_TIMEOUT_MS });
  const found = [...(text ?? '').matchAll(new RegExp(pattern, 'g'))];
  return found.length === 1 ? found[0]!.slice(1).map(toNumber) : undefined;
}

async function numbersNow(page: Page, check: Check): Promise<number[] | undefined> {
  const checked = checkedNumbers(check);
  if (!checked) return undefined;
  const elements = resolveLocator(page, checked.locator);
  return readNumbers(checked.pattern === undefined ? elements : elements.filter({ visible: true }), checked).catch(
    () => undefined,
  );
}

/** Whether the numbers a check found are those it names. */
export async function saysNumbers(page: Page, check: Check): Promise<boolean> {
  return sameNumbers(await numbersNow(page, check), checkedNumbers(check)?.expected);
}

/**
 * What the flow first saw in the place of the checked numbers. A count of elements, and a number with no word beside it,
 * mean the same only on the page that is open now.
 */
export async function numbersAtFirst(page: Page, check: Check): Promise<NumbersAtFirst | undefined> {
  const checked = checkedNumbers(check);
  if (!checked) return undefined;
  const hasWord = checked.pattern !== undefined && /\p{L}/u.test(check.value ?? check.locator ?? '');
  return firstReading(page, checked.locator, { onThisPage: !hasWord }, (kept) =>
    readNumbers(resolveLocator(kept, checked.locator), checked),
  ).catch(() => undefined);
}

/**
 * Repeats a check whose numbers started from others than while exploring. When they changed by as much as they were to
 * change then, the check holds by its change. When they came to the very same numbers, it holds as it is: the flow sets
 * them. Undefined when there is no such change to look for.
 */
export async function repeatChange(
  page: Page,
  check: Check,
  { explored, first, timeoutMs }: { explored: ExploredCheck; first: NumbersAtFirst | undefined; timeoutMs: number },
  evaluateAsItIs: () => Promise<Outcome | undefined>,
): Promise<Outcome | undefined> {
  const change = expectedChange(explored, explored.numbersAtFirst);
  if (!change || first?.values.length !== change.length) return undefined;
  if (sameNumbers(first.values, explored.numbersAtFirst!.values)) return undefined;
  const goal = changedBy(first.values, change);
  const deadline = Date.now() + timeoutMs;
  let numbers = await numbersNow(page, check);
  while (!sameNumbers(numbers, goal) && Date.now() < deadline) {
    if (!sameNumbers(numbers, first.values) && (await evaluateAsItIs())?.status === 'met') break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    numbers = await numbersNow(page, check);
  }
  if (sameNumbers(numbers, goal)) {
    const detail = `${check.locator} went from ${first.values.join(', ')} to ${goal.join(', ')}, the change that was expected while exploring.`;
    // A check that failed while exploring did not find this change, so here the problem did not show.
    return { status: explored.status, detail, asChange: true };
  }
  const outcome = await evaluateAsItIs();
  if (explored.status !== 'violated' || outcome?.status !== 'met' || !sameNumbers(numbers, first.values))
    return outcome;
  return {
    status: 'violated',
    detail: `${check.locator} stayed at ${first.values.join(', ')}, and ${goal.join(', ')} was expected.`,
  };
}
