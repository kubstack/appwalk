import { treeLineOf } from '../browser/aria-snapshot.js';
import { treesOf } from '../browser/frame-sections.js';
import { framePathText, inFrames, parseFramePath } from '../locator-syntax.js';
import { escapeRegExp } from '../regexp.js';
import type { StepResult } from '../types.js';
import { changeableNumbersIn, countsIn, type TextPart } from './changing-counts.js';
import type { NamedStep } from './own-names.js';
import { relativeTimesIn } from './relative-times.js';

/**
 * The name of an element can say something that is different the next time: how many tasks there are ("Tasks (5)"), or
 * how far away a date is ("Due in 3 minutes"). A step that looks for the whole name then finds nothing when the flow runs
 * again, in replay and in its generated test. Such a step looks for the part of the name that lasts instead, where that
 * means the same element. This is the one place that decides it; what counts as a count or a relative time is said in
 * `changing-counts.ts` and `relative-times.ts`.
 */

type PageState = Pick<StepResult, 'url' | 'snapshot'>;

/** The locators of a flow whose names change, each with the locator by what lasts of the name. */
export type LastingLocators = Record<string, string>;

/** What a check looks for is what the flow is about, so it stays as it was. */
const CHECK = 'verifyExpectation';

const BY_ROLE = /^role=([a-z]+)\[name="([^"\\]*)"\]((?: >> nth=\d+)?)$/;
const BY_TEXT = /^text="([^"\\]*)"$/;

/** An element that a locator finds by its whole name, or by its whole text when it has no role. */
export interface NamedElement {
  frames: string[];
  role?: string;
  name: string;
  /** The same locator by a pattern for the name. */
  by: (pattern: string) => string;
}

export function namedElement(locator: unknown): NamedElement | undefined {
  if (typeof locator !== 'string') return undefined;
  const { frames, inner } = parseFramePath(locator);
  const [, role, name, position] = BY_ROLE.exec(inner) ?? [];
  if (role && name)
    return { frames, role, name, by: (pattern) => inFrames(frames, `role=${role}[name=/^${pattern}$/]${position}`) };
  const text = BY_TEXT.exec(inner)?.[1];
  if (!text) return undefined;
  // Unlike a name, a text keeps the line breaks and the indentation it has in the document.
  const spaced = (pattern: string) => pattern.replace(/ +/g, '\\s+');
  return { frames, name: text, by: (pattern) => inFrames(frames, `text=/^\\s*${spaced(pattern)}\\s*$/`) };
}

/** The different names, or texts, that elements like this one have on a page. */
function namesLike({ frames, role }: NamedElement, { snapshot }: PageState): string[] {
  const path = framePathText(frames);
  const lines = treesOf(snapshot)
    .filter((part) => (part.path ?? '') === path)
    .flatMap(({ tree }) => tree.split('\n').flatMap((line) => treeLineOf(line) ?? []));
  const names = lines.flatMap((line) => (role ? (line.role === role ? [line.name] : []) : [line.name, line.value]));
  return [...new Set(names.filter((name) => name !== undefined))];
}

function addressOf({ url }: PageState): string {
  return url.replace(/\?[^#]*/, '');
}

/** Finds what lasts of the names the steps look for. `pages` are those the whole walk saw, the start page included. */
export function findLastingLocators(steps: readonly NamedStep[], pages: readonly PageState[]): LastingLocators {
  const seen = [...pages, ...steps.flatMap(({ result }) => (result ? [result] : []))];
  const found: LastingLocators = {};
  for (const { toolCall, error } of steps) {
    if (!toolCall || error || toolCall.name === CHECK) continue;
    const element = namedElement(toolCall.input.locator);
    const pattern = element && lastingPattern(element, seen);
    if (pattern) found[toolCall.input.locator as string] = element.by(pattern);
  }
  return found;
}

/** The same steps, with every element looked for by what lasts of its name. */
export function withLastingLocators<Step extends Pick<NamedStep, 'toolCall'>>(
  steps: readonly Step[],
  lasting: LastingLocators,
): Step[] {
  return steps.map((step) => {
    const { toolCall } = step;
    if (!toolCall || toolCall.name === CHECK) return step;
    const { locator } = toolCall.input;
    if (typeof locator !== 'string' || !Object.hasOwn(lasting, locator)) return step;
    return { ...step, toolCall: { ...toolCall, input: { ...toolCall.input, locator: lasting[locator] } } };
  });
}

/** A pattern for the name, or undefined when nothing in it changes or the rest would not tell the element apart. */
function lastingPattern(element: NamedElement, seen: readonly PageState[]): string | undefined {
  const { name } = element;
  const times = relativeTimesIn(name);
  const outsideTimes = (part: TextPart) => !times.some(({ start, end }) => part.start < end && start < part.end);
  const numbers = changeableNumbersIn(name).filter(outsideTimes);
  if (times.length + numbers.length === 0) return undefined;

  const pages = seen.map((page) => ({ address: addressOf(page), names: namesLike(element, page) }));
  const addresses = new Set(pages.flatMap(({ address, names }) => (names.includes(name) ? [address] : [])));
  const names = pages.filter(({ address }) => addresses.has(address)).map((page) => page.names);
  const fits = (pattern: string) => {
    const whole = new RegExp(`^${pattern}$`);
    return names.map((onPage) => onPage.filter((other) => whole.test(other)));
  };
  const tellsApart = (pattern: string) => names.length > 0 && fits(pattern).every((found) => found.length <= 1);
  const seenAs = (pattern: string | undefined) => new Set(pattern ? [name, ...fits(pattern).flat()] : [name]);

  const counts = countsIn(name).filter(outsideTimes);
  const usual = patternWithout(name, times, counts);
  const anyNumber = patternWithout(name, times, numbers);
  const openEnd = counts[0] && patternWithOpenEnd(name, times, counts[0]);
  // What only the walk can tell comes first: that more than the count changed, or a number not written as a count.
  const candidates = [
    seenAs(openEnd).size > seenAs(anyNumber).size ? openEnd : undefined,
    seenAs(anyNumber).size > 1 ? anyNumber : undefined,
    usual,
  ];
  return candidates.filter((pattern) => pattern !== undefined).find(tellsApart);
}

const ANY_TIME = '.+';
const ANY_NUMBER = '\\d+(?:[.,]\\d+)*';
const HAS_WORD = /\p{L}/u;

/** The name with any time and any number in these places, or undefined when no word is left of it. */
function patternWithout(name: string, times: TextPart[], numbers: TextPart[]): string | undefined {
  const parts = [
    ...times.map((part) => ({ ...part, any: ANY_TIME })),
    ...numbers.map((part) => ({ ...part, any: ANY_NUMBER })),
  ].sort((left, right) => left.start - right.start);
  if (parts.length === 0) return undefined;
  let [pattern, rest, at] = ['', '', 0];
  for (const { start, end, any } of [...parts, { start: name.length, end: name.length, any: '' }]) {
    const lasting = name.slice(at, start);
    pattern += escapeRegExp(lasting).replaceAll('/', '\\/') + any;
    rest += lasting;
    at = end;
  }
  return HAS_WORD.test(rest) ? pattern : undefined;
}

/** The name up to its first count, and anything after that: "4 open" can become "3 open · 1 done". */
function patternWithOpenEnd(name: string, times: TextPart[], count: TextPart): string | undefined {
  const before = patternWithout(
    name.slice(0, count.end),
    times.filter(({ end }) => end <= count.start),
    [count],
  );
  return before && `${before}(?:\\D.*)?`;
}
