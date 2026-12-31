import type { Page } from 'playwright';
import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import { onlyChecks } from '../agent/steps.js';
import { accessibilityTreeOf } from '../browser/aria-snapshot.js';
import { escapeRegExp } from '../regexp.js';
import type { StepResult } from '../types.js';
import { FRESH, mapStrings, type NamedStep } from './own-names.js';

/**
 * An application numbers its records itself: order #1010, invoice INV-2026-0003. A flow that creates one gets another
 * number each time it runs again, while the record of the explored run is still there. A step that names the explored
 * number would then open that old record, and the flow would be confirmed on it. So the number is read again on every
 * run, where the application says it, and the steps after that use the new one.
 */

type PageState = Pick<StepResult, 'url' | 'snapshot'>;

/**
 * Where a page says the number. `code` is the number with only what is written right before it, which finds the numbers
 * of other records too. The other kinds mean one record, so that a generated test can read the number there.
 */
interface NumberPlace {
  kind: 'address' | 'message' | 'name' | 'code';
  /** A regular expression over `readablePage`, whose first group is the number. */
  pattern: string;
}

export interface CreatedNumber {
  number: string;
  /** The step whose page showed it first, counted from 0 among the steps that are repeated. */
  afterStep: number;
  places: NumberPlace[];
}

/** How a generated test gets the number of a record it creates. */
export interface CreatedNumberSource {
  number: string;
  /** The step after which it can be read, counted from 0 among the steps that are repeated. */
  afterStep: number;
  /** A regular expression over `readablePage`; missing when no place on the page tells the new record from others. */
  pattern?: string;
}

/** A page as the patterns read it. Generated tests build the same text (see `created-number-template.ts`). */
export function readablePage({ url, snapshot }: PageState): string {
  return `${url}\n${accessibilityTreeOf(snapshot)}`;
}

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
function recordNumbersIn(text: string): Occurrence[] {
  return [...text.matchAll(/\d+/g)].flatMap(({ 0: number, index: start }) => {
    const end = start + number.length;
    const [before, after] = [text.slice(Math.max(0, start - 40), start), text.slice(end, end + 6)];
    if (VALUE_BEFORE.test(before) || VALUE_AFTER.test(after)) return [];
    if (IN_RANDOM_ID[0].test(before) || IN_RANDOM_ID[1].test(after)) return [];
    const named = NAMED_AS_RECORD.test(before);
    return named || number.length >= MIN_PLAIN_DIGITS ? [{ number, start, end, named }] : [];
  });
}

/**
 * The numbers that were on no page of the flow until it wrote something, and that one of its later steps names. The
 * steps hold the names of the replay already, and `freshPart` is what is new in them.
 */
export function findCreatedNumbers(
  steps: readonly NamedStep[],
  flow: { startUrl: string; startSnapshot: string },
  freshPart: string,
): CreatedNumber[] {
  const seen = new Set(
    recordNumbersIn(readablePage({ url: flow.startUrl, snapshot: flow.startSnapshot })).map(({ number }) => number),
  );
  const shown = new Map<string, CreatedNumber>();
  const named = new Set<string>();
  let wrote = false;
  let position = -1;
  for (const { toolCall, error, result, network = [] } of steps) {
    if (!toolCall || error || toolCall.name === 'flowComplete') continue;
    position += 1;
    if (!result) continue;
    const isCheck = onlyChecks(toolCall.name);
    for (const [key, input] of Object.entries(toolCall.input)) {
      // "250 results" in a check and 250 typed into a field are values, unless another step names the record by them.
      const isValue = isCheck || key === 'value';
      mapStrings(input, (text) => {
        for (const occurrence of recordNumbersIn(text)) if (!isValue || occurrence.named) named.add(occurrence.number);
        return text;
      });
    }
    const origins = flowOrigins(flow.startUrl, result.url);
    wrote ||= network.some((entry) => isSuccessfulStateChange(entry, origins));
    const page = readablePage(result);
    for (const number of new Set(recordNumbersIn(page).map((occurrence) => occurrence.number))) {
      if (!wrote) seen.add(number);
      if (seen.has(number)) continue;
      const created = shown.get(number) ?? { number, afterStep: position, places: [] };
      shown.set(number, created);
      // Where it is said after a step has named it comes too late for that step.
      if (!named.has(number)) addPlaces(created.places, page, number, freshPart);
    }
  }
  return [...shown.values()].filter(({ number }) => named.has(number));
}

/** A message longer than this is a part of the page, with much in it that differs between runs. */
const MAX_MESSAGE_LENGTH = 120;
/** Elements that say something, unlike the controls and rows every record has. */
const SAYS_SOMETHING = /^- '?(?:alert|dialog|heading|paragraph|status|strong|text)\b/;
const PLACE_ORDER = ['address', 'message', 'name', 'code'] as const;

function addPlaces(places: NumberPlace[], page: string, number: string, freshPart: string): void {
  const [url = '', ...lines] = page.split('\n');
  const add = (kind: NumberPlace['kind'], pattern: string): void => {
    if (!places.some((place) => place.pattern === pattern)) places.push({ kind, pattern });
  };
  const own = (text: string) => recordNumbersIn(text).filter((occurrence) => occurrence.number === number);
  for (const { start, end } of own(url)) {
    const path = /^[a-z]+:\/\/[^/]+(\/[^?#]*)$/i.exec(url.slice(0, start))?.[1];
    if (path) add('address', `^[a-z]+://[^/]+${textPattern(path)}(\\d+)(?=[/?#]|$)`);
    add('code', codePattern(url, start, end));
  }
  for (const line of lines.map((text) => text.trim())) {
    if (!line.includes(number)) continue;
    for (const text of partsOf(line)) {
      for (const { start, end } of own(text)) {
        const [before, after] = [text.slice(0, start), text.slice(end)];
        const words = (before.replace(/\S+$/, '') + after).match(/\p{L}/gu)?.length ?? 0;
        if (SAYS_SOMETHING.test(line) && text.length <= MAX_MESSAGE_LENGTH && words >= 3)
          add('message', `(?:^|"|: )${textPattern(before)}(\\d+)${textPattern(after)}(?:"|$)`);
        const [nameBefore, nameAfter] = [before.lastIndexOf(freshPart), after.indexOf(freshPart)];
        if (nameAfter >= 0) add('name', `(?<!\\d)(\\d+)${textPattern(after.slice(0, nameAfter + freshPart.length))}`);
        if (nameBefore >= 0) add('name', `${textPattern(before.slice(nameBefore))}(\\d+)(?!\\d)`);
        add('code', codePattern(text, start, end));
      }
    }
  }
  places.sort((left, right) => PLACE_ORDER.indexOf(left.kind) - PLACE_ORDER.indexOf(right.kind));
}

/** The name and the text of an element, as its line in the accessibility tree writes them. */
function partsOf(line: string): string[] {
  const [, name, value] = /^- '?[^\s":]+(?: "((?:[^"\\]|\\.)*)")?[^":]*(?:: (.+))?$/.exec(line) ?? [];
  const parts = [name, value?.replace(/^"(.*)"$/, '$1')].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts : [line];
}

/** The number with what is written right before it: "INV-2026-", "#", or the word a plain number follows. */
function codePattern(text: string, start: number, end: number): string {
  const before = /(?:[^\s"']+|[^\s"']+\s)$/.exec(text.slice(0, start))?.[0] ?? '';
  const suffix = /^[-_\p{L}][-_\p{L}\d]*/u.exec(text.slice(end))?.[0] ?? '';
  return `(?<![\\p{L}\\d])${textPattern(before)}(\\d+)${textPattern(suffix)}(?![\\p{L}\\d])`;
}

/** A text in which other numbers, such as a date or a total, may be any. */
function textPattern(text: string): string {
  return escapeRegExp(text).replace(/\d+/g, '\\d+');
}

/** How long a step that names a created record waits for the application to say the new number. */
const NUMBER_TIMEOUT_MS = 2_000;
const NUMBER_POLL_MS = 200;

/**
 * Follows one replay and tells the numbers its records got. A number is new when no page showed it before: neither while
 * exploring, nor in an earlier replay, nor in this one before the step that creates the record.
 */
export class CreatedNumberReader {
  private readonly current = new Map<string, string>();
  private readonly sources = new Map<string, CreatedNumberSource>();
  /** Numbers a step has used already. What the pages say later no longer changes them. */
  private readonly settled = new Set<string>();
  private readonly known = new Map<string, Set<string>>();
  private position = -1;

  constructor(
    private readonly numbers: readonly CreatedNumber[],
    /** What is new in the names of this replay. A generated test makes up its own. */
    private readonly freshPart: string,
    knownPages: readonly PageState[],
  ) {
    if (numbers.length === 0) return;
    const pages = knownPages.map(readablePage);
    for (const { number, places } of numbers)
      this.known.set(number, new Set([number, ...pages.flatMap((page) => this.readAll(places, page))]));
  }

  /** Takes in a page of the replay: the start page, then the one after each step. */
  observe(state: PageState, afterStep: number): void {
    this.position = afterStep;
    if (this.settled.size === this.numbers.length) return;
    const page = readablePage(state);
    for (const created of this.numbers) {
      if (this.settled.has(created.number)) continue;
      if (afterStep >= created.afterStep) this.read(created, page);
      else this.readAll(created.places, page).forEach((number) => this.known.get(created.number)!.add(number));
    }
  }

  /** The input of a step with the numbers of this replay. Waits for one the application has not said yet. */
  async renew<Input>(input: Input, page: Page, stateOf: (page: Page) => Promise<PageState>): Promise<Input> {
    const named = this.numbers.filter(
      ({ number, afterStep }) => afterStep <= this.position && !this.settled.has(number) && names(input, number),
    );
    if (named.length > 0) {
      const deadline = Date.now() + NUMBER_TIMEOUT_MS;
      let state: PageState | undefined;
      while (named.every(({ number }) => !this.current.has(number)) && Date.now() < deadline) {
        if (state) await new Promise((resolve) => setTimeout(resolve, NUMBER_POLL_MS));
        state = await stateOf(page);
        this.observe(state, this.position);
      }
      for (const { number, places } of named) {
        this.settled.add(number);
        if (this.current.has(number) || !state) continue;
        const candidates = this.unseen(number, places, readablePage(state));
        if (candidates.length > 1) {
          throw new Error(
            `This step uses the record that got the number ${number} while exploring. Repeated, the page shows several new numbers (${candidates.slice(0, 5).join(', ')}) and does not tell which one is that record.`,
          );
        }
      }
    }
    return this.fill(input);
  }

  /** Writes the numbers of this replay in place of the explored ones. */
  fill<T>(value: T): T {
    return replaceNumbers(value, this.current);
  }

  /** Turns the numbers of this replay back into the explored ones, to compare the pages of the two. */
  asExplored<T>(value: T): T {
    return replaceNumbers(value, new Map([...this.current].map(([explored, now]) => [now, explored])));
  }

  /** What a generated test needs to do the same. */
  sourcesForTest(): CreatedNumberSource[] {
    return this.numbers.flatMap(({ number }) => (this.current.has(number) ? [this.sources.get(number)!] : []));
  }

  private read(created: CreatedNumber, page: string): void {
    const { number, places } = created;
    const now = this.current.get(number) ?? this.newNumber(number, places, page);
    if (now === undefined) return;
    this.current.set(number, now);
    if (this.sources.get(number)?.pattern !== undefined) return;
    const place = places.find(({ kind, pattern }) => {
      const found = kind === 'code' ? [] : this.readAll([{ kind, pattern }], page);
      return found.length === 1 && found[0] === now;
    });
    this.sources.set(number, {
      number,
      afterStep: this.position,
      ...(place ? { pattern: place.pattern.replaceAll(this.freshPart, FRESH) } : {}),
    });
  }

  /** The number that a place on the page gives to one new record, the most telling place first. */
  private newNumber(number: string, places: readonly NumberPlace[], page: string): string | undefined {
    for (const place of places) {
      const unseen = this.unseen(number, [place], page);
      if (unseen.length === 1) return unseen[0];
    }
    return undefined;
  }

  private unseen(number: string, places: readonly NumberPlace[], page: string): string[] {
    const known = this.known.get(number)!;
    return this.readAll(places, page).filter((found) => !known.has(found));
  }

  /** Every number the places give on a page, each once. */
  private readAll(places: readonly NumberPlace[], page: string): string[] {
    return [
      ...new Set(
        places.flatMap(({ pattern }) => [...page.matchAll(new RegExp(pattern, 'gmu'))].map((match) => match[1]!)),
      ),
    ];
  }
}

function names(input: unknown, number: string): boolean {
  let found = false;
  mapStrings(input, (text) => {
    found ||= recordNumbersIn(text).some((occurrence) => occurrence.number === number);
    return text;
  });
  return found;
}

/** Replaces the numbers wherever a text names a record by them, and leaves amounts and dates with the same digits. */
export function replaceNumbers<T>(value: T, replacements: ReadonlyMap<string, string>): T {
  if (replacements.size === 0) return value;
  return mapStrings(value, (text) => {
    let [result, at] = ['', 0];
    for (const { number, start, end } of recordNumbersIn(text)) {
      const replacement = replacements.get(number);
      if (replacement === undefined) continue;
      result += text.slice(at, start) + replacement;
      at = end;
    }
    return result + text.slice(at);
  });
}
