import { acrossElements } from './regexp.js';

/**
 * The part of Appwalk's locator syntax that has no Playwright selector engine behind it. `label=`, `placeholder=`, `alt=`
 * and `title=` exist in Playwright only as methods of a locator, so both what runs the agent's locator and what writes
 * it into a generated test read this one table and this one reading of the text after the `=`.
 */
export const TEXT_LOCATOR_METHODS = {
  'label=': 'getByLabel',
  'placeholder=': 'getByPlaceholder',
  'alt=': 'getByAltText',
  'title=': 'getByTitle',
} as const;

export type TextLocatorMethod = (typeof TEXT_LOCATOR_METHODS)[keyof typeof TEXT_LOCATOR_METHODS];

/** What to look for: a plain string (matched as a substring), or a regular expression. */
export type LocatorText = { kind: 'string'; text: string } | { kind: 'regexp'; pattern: string; flags: string };

/**
 * Same convention as Playwright's own `text=` engine: `"quoted"` or bare matches as a string, a `/pattern/flags` value is
 * a regular expression. Unlike `text=`, the quotes are only a convention for the model to follow (the locator methods do
 * not parse them), so they are taken off before the text is searched for.
 */
export function parseLocatorText(value: string): LocatorText {
  const regexp = /^\/(.*)\/([a-z]*)$/.exec(value);
  if (regexp) return { kind: 'regexp', pattern: regexp[1]!, flags: regexp[2]! };
  const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value);
  return { kind: 'string', text: quoted ? quoted[1]! : value };
}

/** The locator method and search text a `label=`, `placeholder=`, `alt=` or `title=` locator stands for. */
export function parseTextLocator(locator: string): { method: TextLocatorMethod; text: LocatorText } | undefined {
  for (const [prefix, method] of Object.entries(TEXT_LOCATOR_METHODS)) {
    if (locator.startsWith(prefix)) return { method, text: parseLocatorText(locator.slice(prefix.length)) };
  }
  return undefined;
}

/**
 * For a `text="..."` locator, one that finds the element whose whole text it is even when that goes over several elements
 * inside it. Playwright compares the text of `text="..."` with what a single element says by itself.
 */
export function locatorAcrossElements(locator: string): string | undefined {
  const { frames, inner } = parseFramePath(locator);
  if (!inner.startsWith('text=')) return undefined;
  const wanted = parseLocatorText(inner.slice('text='.length));
  if (wanted.kind !== 'string' || !/\s/.test(wanted.text.trim())) return undefined;
  const pattern = acrossElements(wanted.text).replaceAll('/', '\\/');
  return inFrames(frames, `text=/^\\s*${pattern}\\s*$/`);
}

const TEXT_FILTER = ' >> has-text=';

/** The elements a locator finds that also contain the text. Written by Appwalk itself, never by the agent. */
export function withTextFilter(locator: string, text: string): string {
  return `${locator}${TEXT_FILTER}${JSON.stringify(text)}`;
}

/** Splits off what `withTextFilter` added. */
export function parseTextFilter(locator: string): { locator: string; hasText?: string } {
  const at = locator.lastIndexOf(TEXT_FILTER);
  if (at === -1) return { locator };
  try {
    const hasText: unknown = JSON.parse(locator.slice(at + TEXT_FILTER.length));
    if (typeof hasText === 'string') return { locator: locator.slice(0, at), hasText };
  } catch {
    // Not written by `withTextFilter`: left for Playwright to judge.
  }
  return { locator };
}

const FRAME_PREFIX = 'frame=';
const SEPARATOR = ' >> ';

/** The iframes a locator goes through, from the outside in, and the locator inside the last of them. */
export interface FramePath {
  frames: string[];
  inner: string;
}

export function parseFramePath(locator: string): FramePath {
  const frames: string[] = [];
  let inner = locator;
  for (;;) {
    const separator = inner.indexOf(SEPARATOR);
    if (!inner.startsWith(FRAME_PREFIX) || separator <= FRAME_PREFIX.length) return { frames, inner };
    frames.push(inner.slice(FRAME_PREFIX.length, separator));
    inner = inner.slice(separator + SEPARATOR.length);
  }
}

/** The iframes as text, the way they stand at the start of a locator. */
export function framePathText(frames: readonly string[]): string {
  return frames.map((frame) => `${FRAME_PREFIX}${frame}`).join(SEPARATOR);
}

/** Writes what `parseFramePath` reads. The frames may already be text. */
export function inFrames(frames: readonly string[] | string, inner: string): string {
  const path = typeof frames === 'string' ? frames : framePathText(frames);
  return path === '' ? inner : `${path}${SEPARATOR}${inner}`;
}

/** The frames a locator goes through, also when it carries a text filter. */
export function framesOfLocator(locator: string): string[] {
  return parseFramePath(parseTextFilter(locator).locator).frames;
}

/** A locator of the last of these frames itself, the element that holds it. */
export function frameLocatorOf(frames: readonly string[]): string {
  return inFrames(frames.slice(0, -1), frames.at(-1)!);
}
