import { looksGeneratedId } from '../browser/generated-id.js';
import { onlyLooks } from '../agent/steps.js';
import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import type { StepResult } from '../types.js';
import { pageTextsOf, replacedTexts, type ExploredPage } from './changed-data.js';
import { quantitiesIn } from './changing-counts.js';
import { namedElement } from './lasting-names.js';
import { recordNumbersIn } from './record-numbers.js';

/**
 * A flow that is repeated long after it was explored may find other data: another copy of the application, or the same
 * one after people used it. What it looks for then fails, although nothing is wrong. That shows on the pages before the
 * flow changes anything itself: they already say something else in the place of what the failure is about. An intended
 * change of the application looks the same, so this names a reason not to judge and not what happened.
 */

type Page = Pick<StepResult, 'url' | 'snapshot'>;
type Input = Record<string, unknown>;

export interface OtherData {
  /** Where it shows first: 0 is the page the flow starts on, n the one after its step n. */
  afterStep: number;
  url: string;
  explored: string;
  replayed: string;
}

export interface RepeatedFlow {
  /** The page the flow started on, where it is known, then the one after each step. */
  explored: ReadonlyArray<ExploredPage | undefined>;
  /** The same pages when it was repeated, as far as it got. */
  replayed: readonly Page[];
  /** The repeated steps, each of which leads to the page after it. */
  steps: ReadonlyArray<{ name: string; input: Input }>;
  /** What is new in the names this replay gives to its own records. */
  freshPart: string;
}

/** Stands for what differs between two copies of the same. No page has it. */
const MASK = '\u0000';

/** What an application shows instead of the record an address names shares little with the page of the record. */
const SAME_PAGE_SHARE = 0.5;

/** The other data behind the failure of a step with this input, or nothing when no page tells of any. */
export function findOtherData({ explored, replayed, steps, freshPart }: RepeatedFlow, failed: Input) {
  const isAbout = relevanceTo(failed);
  for (const [position, page] of replayed.entries()) {
    const original = explored[position];
    const step = steps[position - 1];
    if (step && original && savesSomething(step, original)) return undefined;
    if (!original || withRecordsMasked(original.url) !== withRecordsMasked(page.url)) continue;
    const [before, now] = [pageTextsOf(original), pageTextsOf(page)];
    const changes = replacedTexts(before, now).filter(
      ({ explored: text, replayed: other }) => !now.includes(text) && !other.includes(freshPart),
    );
    const change = changes.find(isAbout) ?? (isOtherRecord(page.url, before, now) ? changes[0] : undefined);
    if (change) return { afterStep: position, url: page.url, ...change } satisfies OtherData;
  }
  return undefined;
}

/** Roles of elements that people open, not ones they save with. */
const OPENS = /^role=(?:link|row|gridcell|cell|tab|treeitem|heading|listitem)\b|^a\[/;

/** Whether the flow changed the data in this step. Some applications send a request that writes also to read, so one
 * sent by only opening something does not count. */
function savesSomething({ name, input }: { name: string; input: Input }, { url, network = [] }: ExploredPage): boolean {
  if (onlyLooks(name) || (name === 'click' && OPENS.test(String(input.locator)))) return false;
  return network.some((entry) => isSuccessfulStateChange(entry, flowOrigins(url, url)));
}

/** Whether a text of a page that now says something else can be why a step with this input fails. */
function relevanceTo({ locator, value }: Input): (change: { explored: string; replayed: string }) => boolean {
  const named = namedElement(locator)?.name ?? (typeof locator === 'string' ? locator : undefined);
  const wanted = [named, typeof value === 'string' ? value : undefined].filter((text) => text !== undefined);
  const expected = typeof value === 'string' ? value : (named ?? '');
  const asksForNumber = withNumbersMasked(expected) !== unsigned(expected);
  return ({ explored, replayed }) => {
    if (/[\p{L}\p{N}]/u.test(explored) && wanted.some((text) => sharesText(text, explored))) return true;
    return asksForNumber && differsInNumbers(explored, replayed);
  };
}

/** Shorter texts are in many others by chance. */
const MIN_SHARED_LENGTH = 3;

function sharesText(one: string, other: string): boolean {
  const [short, long] = one.length < other.length ? [one, other] : [other, one];
  return short === long || (short.trim().length >= MIN_SHARED_LENGTH && long.includes(short));
}

/** Totals and counts hang together across the pages of an application, so one that differs puts the others in doubt. */
function differsInNumbers(explored: string, replayed: string): boolean {
  const masked = withNumbersMasked(explored);
  return masked !== unsigned(explored) && masked === withNumbersMasked(replayed);
}

/** A sign before a number is part of it here, where a hyphen in a code is not. */
const unsigned = (text: string): string => text.replace(/(^|[\s(])[-−+](?=[\p{Sc}\d])/gu, '$1');

function withNumbersMasked(text: string): string {
  const plain = unsigned(text);
  let [masked, at] = ['', 0];
  for (const { start, end } of quantitiesIn(plain)) {
    masked += plain.slice(at, start) + MASK;
    at = end;
  }
  return masked + plain.slice(at);
}

/** An address with what names a record in it left out: another copy of an application gives its records other ids, and
 * the page is the same one. */
function withRecordsMasked(url: string): string {
  if (!URL.canParse(url)) return url;
  const { origin, pathname, search, hash } = new URL(url);
  const place = (pathname + search + hash).replace(/[^/?&=#]+/g, (part) => (looksGeneratedId(part) ? MASK : part));
  let [masked, at] = [origin, 0];
  for (const { start, end } of recordNumbersIn(place).filter(({ named }) => named)) {
    masked += place.slice(at, start) + MASK;
    at = end;
  }
  return masked + place.slice(at);
}

function isOtherRecord(url: string, before: readonly string[], now: readonly string[]): boolean {
  if (before.length === 0 || !withRecordsMasked(url).includes(MASK)) return false;
  return before.filter((text) => now.includes(text)).length / before.length < SAME_PAGE_SHARE;
}
