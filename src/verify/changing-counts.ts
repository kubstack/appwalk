import { recordNumbersIn } from './record-numbers.js';
import { LANGUAGES } from './languages.js';

/** A part of a text, by its first character and the one after its last. */
export interface TextPart {
  start: number;
  end: number;
}

/** A number by itself, with its thousands or decimals: not one inside a code, an address, a time or an amount. */
const NUMBER = /(?<![\p{L}\p{N}#№/:_+-]|[\p{N}\p{L}][.,]|\p{Sc}\s?)\d+(?:[.,]\d+)*(?![\p{L}\p{N}/:_%-]|\s?\p{Sc})/gu;
/** A number beside the sign, the abbreviation or the code of a currency. */
const AMOUNT =
  /(?:(?<=\p{Sc}\s?)|(?<![\p{L}\p{N}#№/:_+.,-])(?=[\d.,]+\s?(?:\p{Sc}|(?:Kč|kr|zł|Ft|lei|[A-Z]{3})(?!\p{L}))))\d+(?:[.,]\d+)*/gu;
const YEAR = /^(?:19|20)\d\d$/;
/** What stands beside the number of a date, a time or an amount, apart from the names of months. */
const WORDS_OF_VALUES = ['am', 'pm', 'kč', 'kr', 'zł', 'ft', 'lei'];
/** From this many digits on, a number after a word names a record more often than it counts: "Order 1010 details". */
const RECORD_DIGITS = 3;

let valueWords: Set<string> | undefined;

/** The words that make a number beside them a part of a date, a time or an amount. */
function wordsOfValues(): Set<string> {
  valueWords ??= new Set([
    ...WORDS_OF_VALUES,
    ...LANGUAGES.flatMap((language) =>
      (['long', 'short'] as const).flatMap((month) => {
        const format = new Intl.DateTimeFormat(language, { day: 'numeric', month, timeZone: 'UTC' });
        return Array.from({ length: 12 }, (_, index) => format.formatToParts(Date.UTC(2026, index, 1)))
          .flat()
          .flatMap(({ type, value }) => (type === 'month' ? [value.toLowerCase().replace(/\.$/, '')] : []));
      }),
    ),
  ]);
  return valueWords;
}

/** The numbers of a text that can change while it means the same: not those of a record, a date, a time or an amount. */
export function changeableNumbersIn(text: string): TextPart[] {
  const ofRecords = new Set(recordNumbersIn(text).flatMap(({ start, named }) => (named ? [start] : [])));
  return [...text.matchAll(NUMBER)].flatMap(({ 0: number, index: start }) => {
    const end = start + number.length;
    if (YEAR.test(number) || ofRecords.has(start)) return [];
    const isCurrencyCode = /^\s[A-Z]{3}(?!\p{L})/u.test(text.slice(end));
    const beside = [/(\p{L}+)\.?\s$/u.exec(text.slice(0, start)), /^\.?\s(\p{L}+)/u.exec(text.slice(end))];
    if (isCurrencyCode || beside.some((word) => word && wordsOfValues().has(word[1]!.toLowerCase()))) return [];
    return [{ start, end }];
  });
}

/** The numbers of a text that say how much there is: those that can change, and amounts such as "$40". */
export function quantitiesIn(text: string): TextPart[] {
  const amounts = [...text.matchAll(AMOUNT)].map(({ 0: number, index: start }) => ({
    start,
    end: start + number.length,
  }));
  return [...changeableNumbersIn(text), ...amounts].sort((left, right) => left.start - right.start);
}

/**
 * The numbers that are written as a count: "(5)", "5 open". A number that ends a text ("Page 2", "Inbox 5") can as well
 * be a position, and a long one after a word ("Order 1010 details") the number of a record.
 */
export function countsIn(text: string): TextPart[] {
  return changeableNumbersIn(text).filter(({ start, end }) => {
    const [before, after] = [text.slice(0, start), text.slice(end)];
    // "(555) 123" is a telephone number.
    if (before.endsWith('(') && after.startsWith(')')) return !/^\)\s*\d/.test(after);
    if (!/^\s\p{L}/u.test(after)) return false;
    return !(/\p{L}\s$/u.test(before) && text.slice(start, end).replace(/\D/g, '').length >= RECORD_DIGITS);
  });
}
