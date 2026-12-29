import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { escapeRegExp } from '../regexp.js';
import type { ExpectationObservation } from '../types.js';

/**
 * A generated test runs long after its flow was explored, on data that has moved on: there are more orders, and the
 * newest has another number. So a number the flow had no part in stands for any number in its test. This is the one
 * place that says which numbers those are and how a test is written without them.
 */

/** A pattern for a text in which every number stands for any number. */
export function withAnyNumbers(text: string): string {
  return escapeRegExp(text).replace(/\d+(?:(?:\\\.|,|:)\d+)*/g, '\\d+(?:[.,:]\\d+)*');
}

/**
 * The same for a text looked for in an element. Its own text can have line breaks where the page shows a space, and no
 * space at all between two elements (a title and its message).
 */
export function textWithAnyNumbers(text: string): string {
  return withAnyNumbers(text).replace(/\s+/g, '\\s*');
}

/** Steps that show what the application holds and change nothing in it. */
const LOOKING_AROUND = new Set([
  'goBack',
  'goForward',
  'hover',
  'openInNewTab',
  'openTab',
  'reload',
  'scroll',
  'setViewportSize',
  'switchTab',
  'verifyExpectation',
  'waitFor',
]);

/**
 * Whether the steps only opened pages and looked at them, so that no number on the page they led to is their doing.
 * After any other step a number can be its result (a total, a counter), and so it can after an address with a query,
 * which may carry what someone would type (`?amount=500`).
 */
export function onlyOpenedPages(steps: readonly EvidenceEntry[], startUrl: string): boolean {
  let url = startUrl;
  return steps.every((step) => {
    const before = url;
    url = step.result?.url ?? url;
    const { name, input } = step.toolCall!;
    if (name === 'navigate') return !String(input.url).includes('?');
    if (name === 'click')
      return withoutQuery(before) !== withoutQuery(url) && (isLink(input.locator) || !saved(step, url));
    return LOOKING_AROUND.has(name);
  });
}

/** A link opens a page. Any other element that leads to one can save something first. */
function isLink(locator: unknown): boolean {
  return /^(?:role=link\b|a\[href)/.test(String(locator));
}

/** Some applications read their data with a POST too, so this alone does not say that a step changed anything. */
function saved({ network }: EvidenceEntry, url: string): boolean {
  return network.some((request) => isSuccessfulStateChange(request, flowOrigins(url, url)));
}

function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/s, '');
}

/** What a check says about the page once its numbers may be any: a text it contains, or that there are some elements. */
export type NumberlessCheck = { locator: string; pattern: string } | { locator: string; pattern?: undefined };

/** The check without the numbers it depends on, or undefined when it depends on none. */
export function withoutNumbers({
  assertion,
  locator,
  value,
  expectedCount,
}: ExpectationObservation): NumberlessCheck | undefined {
  if (!locator) return undefined;
  if (assertion === 'count') return expectedCount ? { locator } : undefined;
  if (assertion === 'containsText')
    return value && /\d/.test(value) ? { locator, pattern: textWithAnyNumbers(value) } : undefined;
  if (assertion !== 'visible' && assertion !== 'appeared' && assertion !== 'stayed') return undefined;
  // Looked for by itself, a text with any number could be found several times, so the page is asked whether it has it.
  const text = /^text="([^"]*\d[^"]*)"$/.exec(locator)?.[1];
  return text === undefined ? undefined : { locator: 'body', pattern: textWithAnyNumbers(text) };
}
