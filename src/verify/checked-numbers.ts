import { acrossElements, escapeRegExp } from '../regexp.js';
import type { ExpectationObservation, NumbersAtFirst } from '../types.js';
import { quantitiesIn } from './changing-counts.js';
import { namedElement } from './lasting-names.js';

/**
 * A check can hold a number that the flow itself changes: after a task is added, the button says "Tasks (2)". What the
 * flow saved is still there when it runs again, so then "Tasks (3)" is right and the change is what repeats, one more.
 * Other numbers are the same every time: a quantity set to 5, the one result of a search. Which of the two a number is
 * shows in the replay (`verifyExpectation`), and nothing here guesses it.
 */

type NumberedCheck = Pick<ExpectationObservation, 'assertion' | 'locator' | 'value' | 'expectedCount'>;

/** The numbers a check expects, and how to read what the page has in their place. */
export interface CheckedNumbers {
  expected: number[];
  /** The element, whichever numbers it says. */
  locator: string;
  /** Finds the numbers in what the element says. Without it, the elements themselves are counted. */
  pattern?: string;
  /** Whether that is the accessible name of the element, and not its text. */
  inName: boolean;
}

/** One number, as `quantitiesIn` tells them. */
const NUMBER = '(\\d+(?:[.,]\\d+)*)';
/** A separator of thousands, as in "1,400.50" and "1.400,50". */
export const THOUSANDS = '[.,](?=\\d{3}(?!\\d))';

export function toNumber(text: string): number {
  return Number(text.replace(new RegExp(THOUSANDS, 'g'), '').replace(',', '.'));
}

export function checkedNumbers({
  assertion,
  locator,
  value,
  expectedCount,
}: NumberedCheck): CheckedNumbers | undefined {
  if (!locator) return undefined;
  if (assertion === 'count')
    return expectedCount === undefined ? undefined : { expected: [expectedCount], locator, inName: false };
  if (assertion === 'containsText') {
    const read = value === undefined ? undefined : numbersOf(value, acrossElements);
    return read && { ...read, locator, inName: false };
  }
  if (assertion !== 'visible') return undefined;
  const element = namedElement(locator);
  const read = element && numbersOf(element.name, element.role ? escapeRegExp : acrossElements);
  if (!read) return undefined;
  const inLocator = read.pattern.replaceAll('/', '\\/');
  return { ...read, locator: element.by(inLocator), inName: element.role !== undefined };
}

/** The numbers of a text and a pattern that reads what stands in their place. */
function numbersOf(
  text: string,
  toPattern: (part: string) => string,
): { expected: number[]; pattern: string } | undefined {
  const parts = quantitiesIn(text);
  if (parts.length === 0) return undefined;
  let [pattern, at] = ['', 0];
  for (const { start, end } of parts) {
    pattern += withGaps(text.slice(at, start), toPattern) + NUMBER;
    at = end;
  }
  return {
    expected: parts.map(({ start, end }) => toNumber(text.slice(start, end))),
    pattern: `(?<!\\d|\\d[.,])${pattern}${withGaps(text.slice(at), toPattern)}(?![.,]?\\d)`,
  };
}

/** `acrossElements` takes the spaces off the ends of a text, and here they stand next to a number. */
function withGaps(part: string, toPattern: (part: string) => string): string {
  if (toPattern === escapeRegExp) return escapeRegExp(part);
  const [, before, inner, after] = /^(\s*)(.*?)(\s*)$/s.exec(part)!;
  return `${before ? '\\s*' : ''}${toPattern(inner!)}${after ? '\\s*' : ''}`;
}

/** By how much the numbers of a check were to change since the flow first saw them. Undefined when by nothing. */
export function expectedChange(check: NumberedCheck, first: NumbersAtFirst | undefined): number[] | undefined {
  const expected = checkedNumbers(check)?.expected;
  if (!expected || first?.values.length !== expected.length) return undefined;
  const change = expected.map((number, index) => rounded(number - first.values[index]!));
  return change.some((by) => by !== 0) ? change : undefined;
}

export function changedBy(numbers: readonly number[], change: readonly number[]): number[] {
  return numbers.map((number, index) => rounded(number + change[index]!));
}

export function sameNumbers(left: readonly number[] | undefined, right: readonly number[] | undefined): boolean {
  return left !== undefined && right !== undefined && left.join() === right.join();
}

/** Amounts have decimals, and 0.1 + 0.2 is not 0.3. */
function rounded(number: number): number {
  return Math.round(number * 1000) / 1000;
}
