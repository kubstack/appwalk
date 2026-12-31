/** What makes a number the name of a record, however short it is: "#12", "INV-12", "/orders/12". */
const NAMED_AS_RECORD = /(?:[#№]|(?<![\p{L}\d])\p{Lu}[\p{Lu}\d]*[-_](?:\d+[-_])*|\p{L}\/)$/u;
/** Digits inside a random id, such as "1ipNZtw", are no number. "INV0003" is one. */
const IN_RANDOM_ID = [/\d\p{L}+$/u, /^\p{L}/u] as const;
/** Shorter numbers are counts, pages and quantities far more often. */
const MIN_PLAIN_DIGITS = 3;
/** Amounts, times and dates, and the position in a locator: values of the page, not names of records. */
const VALUE_BEFORE = /(?:\d[.,:\s]|\p{Sc}\s?|nth=)$/u;
const VALUE_AFTER = /^(?:[.,:]\d|\s\d{3}(?!\d)|\s?(?:\p{Sc}|%|Kč|kr|zł|[A-Z]{3}(?!\p{L}))|-\d{2}(?!\d))/u;

interface Occurrence {
  number: string;
  start: number;
  end: number;
  /** Written the way records are named, not only a number long enough to be one. */
  named: boolean;
}

/** The numbers in a text that can name a record. */
export function recordNumbersIn(text: string): Occurrence[] {
  return [...text.matchAll(/\d+/g)].flatMap(({ 0: number, index: start }) => {
    const end = start + number.length;
    const [before, after] = [text.slice(Math.max(0, start - 40), start), text.slice(end, end + 6)];
    if (VALUE_BEFORE.test(before) || VALUE_AFTER.test(after)) return [];
    if (IN_RANDOM_ID[0].test(before) || IN_RANDOM_ID[1].test(after)) return [];
    const named = NAMED_AS_RECORD.test(before);
    return named || number.length >= MIN_PLAIN_DIGITS ? [{ number, start, end, named }] : [];
  });
}
