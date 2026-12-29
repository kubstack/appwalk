import { accessibilityTreeOf } from '../browser/aria-snapshot.js';
import { escapeRegExp } from '../regexp.js';
import type { NamedStep } from './own-names.js';

/**
 * A button can say how far away its date is: "Due date in 3 minutes". A minute later it has another name, so a step that
 * looks for this one finds nothing when the flow runs again, in replay and in its generated test. Such a step looks for
 * the rest of the name instead, where that means the same element.
 */

/** The languages whose relative times are known. */
const LANGUAGES = 'en cs da de es fi fr hu it ja ko nb nl pl pt ro ru sk sv tr uk zh'.split(' ');
const UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'year'] as const;
const STYLES = ['long', 'short', 'narrow'] as const;
/** How languages write one of something, where it is not a number: "an hour ago", "in einem Monat". */
const ONE = 'an?|one|eine[mr]?|une?|una|uma?|en|ett?';
/** Languages have up to three forms of a unit; these numbers bring out each of them, for the past and the future. */
const AMOUNTS = [1, 2, 5].flatMap((amount) => [amount, -amount]);

/** Most names have no amount at all, and need no closer look. */
const AMOUNT = new RegExp(`\\d|\\b(?:${ONE})\\b`, 'i');

let relativeTime: RegExp | undefined;

/** Finds a relative time in a text, such as "in 3 minutes" or "vor einer Stunde". */
function relativeTimePattern(): RegExp {
  if (relativeTime) return relativeTime;
  const phrases = LANGUAGES.flatMap((language) =>
    STYLES.flatMap((style) => {
      const format = new Intl.RelativeTimeFormat(language, { style });
      return UNITS.flatMap((unit) =>
        AMOUNTS.map((amount) =>
          format
            .formatToParts(amount, unit)
            .map(({ type, value }) =>
              type === 'literal'
                ? escapeRegExp(value).replace(/\s+/g, '\\s+')
                : Math.abs(amount) === 1
                  ? `(?:\\d+|${ONE})`
                  : '\\d+',
            )
            .join(''),
        ),
      );
    }),
  );
  const longestFirst = [...new Set(phrases)].sort((left, right) => right.length - left.length);
  relativeTime = new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  return relativeTime;
}

const NAMED_ELEMENT = /^role=([a-z]+)\[name="([^"]*)"\](?: >> nth=\d+)?$/;
/** What a check looks for is what the flow is about, so it stays as it was. */
const CHECK = 'verifyExpectation';

/** The same steps, with the elements that are named by a relative time looked for by the rest of their name. */
export function withoutRelativeTimes<Step extends NamedStep>(steps: readonly Step[]): Step[] {
  let page: string | undefined;
  return steps.map((step) => {
    const before = page;
    page = step.result?.snapshot ?? page;
    const { toolCall } = step;
    if (!toolCall || toolCall.name === CHECK || before === undefined) return step;
    const { locator } = toolCall.input;
    if (typeof locator !== 'string') return step;
    return {
      ...step,
      toolCall: { ...toolCall, input: { ...toolCall.input, locator: byLastingName(locator, before) } },
    };
  });
}

/** The locator by the part of the name that lasts, or as it is when that would also find other elements of the page. */
function byLastingName(locator: string, snapshot: string): string {
  const [, role, name] = NAMED_ELEMENT.exec(locator) ?? [];
  if (!role || !name || !AMOUNT.test(name)) return locator;
  const time = relativeTimePattern().exec(name);
  if (!time) return locator;
  const [start, end] = [name.slice(0, time.index), name.slice(time.index + time[0].length)];
  if (!/\p{L}/u.test(start + end)) return locator;
  const lasting = `^${escapeRegExp(start)}.+${escapeRegExp(end)}$`;
  const others = namesOf(role, snapshot).filter((other) => other !== name && new RegExp(lasting).test(other));
  return others.length > 0 ? locator : locator.replace(`"${name}"`, () => `/${lasting.replaceAll('/', '\\/')}/`);
}

/** The names of the elements of a role on a page. */
function namesOf(role: string, snapshot: string): string[] {
  const element = new RegExp(`^\\s*- '?${role} "((?:[^"\\\\]|\\\\.)*)"`);
  return accessibilityTreeOf(snapshot)
    .split('\n')
    .flatMap((line) => element.exec(line)?.[1] ?? []);
}
