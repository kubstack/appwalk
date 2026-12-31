import { accessibilityTreeOf, treeLineText } from '../browser/aria-snapshot.js';
import { countsIn, quantitiesIn, type TextPart } from '../verify/changing-counts.js';
import { checkedNumbers } from '../verify/checked-numbers.js';
import { relativeTimesIn } from '../verify/relative-times.js';
import type { StepResult } from '../types.js';
import type { LoopStep } from './loop-types.js';

/**
 * A button that says "Tasks (5)" can be wrong after a task is added, and nobody sees it when the agent checks only that
 * the task is there. Whether a count should have changed is the agent's to say, so it is told which ones it left out.
 */

type Page = Pick<StepResult, 'url' | 'snapshot'>;

export interface UncheckedCount {
  before: string;
  now: string;
}

/** Enough to recognize what was forgotten; a page full of counts is not what the flow is about. */
const MAX_COUNTS = 5;
/** A longer text is one that has numbers in it, not one that counts something. */
const MAX_COUNT_TEXT_CHARS = 100;

/**
 * The counts on the page a flow ends on that were on it before the flow saved something, each with what it said then.
 * Those that changed come first. None when a check of the flow read a number of the page since: the agent thought of it.
 * `saves` tells which steps saved something.
 */
export function uncheckedCounts(
  start: Page,
  steps: readonly LoopStep[],
  saves: (step: LoopStep) => boolean,
): UncheckedCount[] {
  const firstSave = steps.findIndex(saves);
  if (firstSave < 0 || steps.slice(firstSave).some(readsNumber)) return [];
  const pagesOf = (part: readonly LoopStep[]): Page[] => part.flatMap(({ result }) => result ?? []);
  const last = pagesOf(steps.slice(firstSave)).at(-1);
  if (!last) return [];
  const earlier = [start, ...pagesOf(steps.slice(0, firstSave))].filter((page) => addressOf(page) === addressOf(last));
  const before = new Map(earlier.flatMap((page) => [...countTexts(page)]));
  const counts = [...countTexts(last)].flatMap(([rest, now]) => {
    const said = before.get(rest);
    return said === undefined ? [] : [{ before: said, now }];
  });
  const changed = counts.filter(({ before: said, now }) => said !== now);
  return [...changed, ...counts.filter((count) => !changed.includes(count))].slice(0, MAX_COUNTS);
}

/** Whether a check looked at a number that an element says. How many elements there are tells nothing about it. */
function readsNumber({ result, error }: LoopStep): boolean {
  const check = error ? undefined : result?.expectation;
  return check !== undefined && check.status !== 'unknown' && checkedNumbers(check)?.pattern !== undefined;
}

function addressOf({ url }: Page): string {
  return url.replace(/[?#].*$/s, '');
}

/** The texts of a page that count something, by the text without the counts. One that is there twice tells nothing. */
function countTexts({ snapshot }: Page): Map<string, string> {
  const texts = new Map<string, Set<string>>();
  for (const line of accessibilityTreeOf(snapshot).split('\n')) {
    const text = treeLineText(line);
    if (text === undefined || text.length > MAX_COUNT_TEXT_CHARS) continue;
    const times = relativeTimesIn(text);
    const isTime = ({ start, end }: TextPart) => times.some((time) => time.start < end && start < time.end);
    if (countsIn(text).every(isTime)) continue;
    const rest = withoutParts(text, quantitiesIn(text));
    texts.set(rest, (texts.get(rest) ?? new Set()).add(text));
  }
  return new Map([...texts].flatMap(([rest, said]) => (said.size === 1 ? [[rest, [...said][0]!] as const] : [])));
}

function withoutParts(text: string, parts: readonly TextPart[]): string {
  return parts.reduceRight((rest, { start, end }) => `${rest.slice(0, start)}#${rest.slice(end)}`, text);
}
