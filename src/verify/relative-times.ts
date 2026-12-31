import { escapeRegExp } from '../regexp.js';
import type { TextPart } from './changing-counts.js';
import { LANGUAGES } from './languages.js';

const UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'year'] as const;
const STYLES = ['long', 'short', 'narrow'] as const;
/** How languages write one of something, where it is not a number: "an hour ago", "in einem Monat". */
const ONE = 'an?|one|eine[mr]?|une?|una|uma?|en|ett?';
/** Languages have up to three forms of a unit; these numbers bring out each of them, for the past and the future. */
const AMOUNTS = [1, 2, 5].flatMap((amount) => [amount, -amount]);

/** Most texts have no amount at all, and need no closer look. */
const AMOUNT = new RegExp(`\\d|\\b(?:${ONE})\\b`, 'i');

let relativeTime: RegExp | undefined;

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
  relativeTime = new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  return relativeTime;
}

/** The relative times in a text, such as "in 3 minutes" or "vor einer Stunde". */
export function relativeTimesIn(text: string): TextPart[] {
  if (!AMOUNT.test(text)) return [];
  return [...text.matchAll(relativeTimePattern())].map(({ 0: time, index }) => ({
    start: index,
    end: index + time.length,
  }));
}
