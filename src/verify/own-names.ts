import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import type { NetworkEntry } from '../evidence/recorder.js';
import { accessibilityTreeOf } from '../browser/aria-snapshot.js';
import { treesOf } from '../browser/frame-sections.js';
import { withTextFilter } from '../locator-syntax.js';
import { escapeRegExp } from '../regexp.js';
import { findCredentialReferences } from '../security/credential-references.js';
import { containsRedactedValue } from '../security/redaction.js';
import type { StepResult } from '../types.js';
import { findLastingLocators, withLastingLocators, type LastingLocators } from './lasting-names.js';

/**
 * A clean browser is not a clean application: what a flow created while it was explored is still there when the flow
 * runs again, in replay and in its generated test. Typed again under the same name, a new record stands next to the
 * old one and no step can tell them apart. So a name the flow gave to something it created is made new on every run,
 * and the steps that look for the record look for the new name.
 *
 * `FRESH` stands for the part that differs between runs. Replay fills it in (`fillFreshNames`); code generation turns it
 * into a variable of the test. It is a private-use character, which no page text or locator contains.
 */
export const FRESH = '\uE000';

/** Only consonants: letters pass where a field takes a name, and no word can come out of them. */
export const FRESH_LETTERS = 'bcdfghjklmnpqrstvwxz';
export const FRESH_LENGTH = 5;

/** A value longer than this has its end replaced instead of extended, so that a flow testing a limit stays within it. */
const LONG_NAME = 60;

/** A step of a flow, as evidence records it. */
export interface NamedStep {
  toolCall?: { name: string; input: Record<string, unknown> };
  error?: string;
  result?: StepResult;
  network?: NetworkEntry[];
}

export function createFreshPart(random: () => number = Math.random): string {
  return Array.from({ length: FRESH_LENGTH }, () => FRESH_LETTERS[Math.floor(random() * FRESH_LETTERS.length)]).join(
    '',
  );
}

/** Writes the part that differs between runs into every string of a value. */
export function fillFreshNames<T>(value: T, freshPart: string): T {
  return mapStrings(value, (text) => text.replaceAll(FRESH, freshPart));
}

/** The same value with every string in it changed. */
export function mapStrings<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as T;
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)])) as T;
  }
  return value;
}

/** One replay of a flow, with everything the flow created renamed. */
export interface RenamedReplay<Step> {
  /** Names the flow gave to records it created. */
  ownNames: string[];
  /** The letters that make those names new in this replay. */
  freshPart: string;
  /** What lasts of the names the steps look for, as the generated test needs it. */
  lastingLocators: LastingLocators;
  /** The steps to replay. */
  steps: Step[];
  /** The same under the names the flow was explored with, for a replay on the responses captured then. */
  stepsAsExplored: Step[];
  /** The result of that replay under the names the flow was explored with, to compare the pages of the two. */
  asExplored<Result extends { finalSnapshot: string; steps: StepResult[] }>(result: Result): Result;
}

/**
 * Prepares the replay of a flow under new names, and by what lasts of the names of elements. `steps` are the ones that ran
 * and `evidence` is their record, entry by entry: evidence has secrets taken out of its inputs, so it can say what the
 * pages showed but not be replayed. `walk` holds the pages of the other flows of the same walk.
 */
export function renameForReplay<Step extends Omit<NamedStep, 'result'>>(
  steps: readonly Step[],
  evidence: readonly NamedStep[],
  flow: { startUrl: string; startSnapshot: string },
  walk: ReadonlyArray<Pick<StepResult, 'url' | 'snapshot'>> = [],
): RenamedReplay<Omit<Step, 'result'> & Pick<NamedStep, 'result'>> {
  const ownNames = findOwnNames(evidence, flow);
  const freshPart = createFreshPart();
  const withPages = steps.map((step, position) => ({ ...step, result: evidence[position]?.result }));
  const pages = [{ url: flow.startUrl, snapshot: flow.startSnapshot }, ...walk];
  const marked = withFreshNames(withPages, ownNames);
  return {
    ownNames,
    freshPart,
    lastingLocators: findLastingLocators(withFreshNames(evidence, ownNames), pages),
    steps: fillFreshNames(withLastingLocators(marked, findLastingLocators(marked, pages)), freshPart),
    stepsAsExplored: withLastingLocators(withPages, findLastingLocators(withPages, pages)),
    asExplored: (result) => ({
      ...result,
      finalSnapshot: withExploredNames(result.finalSnapshot, ownNames, freshPart),
      steps: result.steps.map((step) => ({
        ...step,
        snapshot: withExploredNames(step.snapshot, ownNames, freshPart),
      })),
    }),
  };
}

/** Turns the names a replay used back into the ones the flow was explored with, to compare the pages of the two. */
export function withExploredNames<T>(value: T, names: readonly string[], freshPart: string): T {
  const explored = names.map((name) => [fillFreshNames(freshName(name), freshPart), name] as const);
  return mapStrings(value, (text) => explored.reduce((result, [fresh, name]) => result.replaceAll(fresh, name), text));
}

/** The name with the place of its varying part marked. */
function freshName(name: string): string {
  const at = /^[^\s@]+(?=@[^\s@]+$)/.exec(name)?.[0];
  if (at) return `${at}${FRESH}${name.slice(at.length)}`;
  const separator = /\s/.test(name) ? ' ' : '';
  if (name.length <= LONG_NAME) return `${name}${separator}${FRESH}`;
  return `${name.slice(0, -(FRESH_LENGTH + separator.length)).trimEnd()}${separator}${FRESH}`;
}

/** Text that names a record: letters, on one line, and neither an address nor something only the login knows. */
function canBeName(value: string): boolean {
  return (
    (value.match(/\p{L}/gu)?.length ?? 0) >= 3 &&
    !/[\r\n]/.test(value) &&
    !/^[a-z][a-z\d+.-]*:\/\//i.test(value) &&
    findCredentialReferences(value).length === 0 &&
    !containsRedactedValue(value)
  );
}

/** What a page and its frames say apart from their fields: a field that holds a typed value does not show that anything was created. */
function pageTextOf(snapshot: string): string {
  return treesOf(snapshot)
    .map(({ tree }) => tree)
    .join('\n')
    .split('\n')
    .filter((line) => !/^\s*- '?(?:textbox|searchbox|combobox)\b/.test(line))
    .map((line) => line.replaceAll('\\"', '"'))
    .join('\n');
}

/** The separate pieces of text a page consists of: the names of its elements and the texts beside them. */
function pageTextsOf(snapshot: string): string[] {
  return pageTextOf(snapshot)
    .split('\n')
    .flatMap((line) => {
      const [, name, text] = /^\s*- '?(?:\w+(?: "(.*?)")?[^":]*)(?:: (.+))?$/.exec(line) ?? [];
      return [name, text?.replace(/^"(.*)"$/, '$1')].flatMap((piece) => (piece?.trim() ? [piece.trim()] : []));
    });
}

const SEARCH_FIELD = /search|filter|query|find\b/i;

/** A long text can be shown in many pieces (the cells of a table). This many are enough to tell its record apart. */
const MAX_PIECES = 5;

/**
 * The names this flow gave to records it created: typed into a field or a dialog, on no page before that, and shown by the
 * application after a write of its own went through. A value typed to look for something that exists fails one of these.
 *
 * An application may show what was typed in pieces instead of as it stands: the note "Call Eva #work" as a text and a
 * tag beside it, or a line of it in each paragraph. Steps then look for the pieces, so each of them is a name.
 *
 * A name around an earlier one ("Trip" changed to "Trip to Rome") is new with it: only the earlier one is listed.
 *
 * A look-alike of an earlier name ("TRIP" after "Trip") is one too, even when the application refused it: typed as it
 * stands next to a renamed record, it would no longer look like that record.
 */
export function findOwnNames(steps: readonly NamedStep[], flow: { startUrl: string; startSnapshot: string }): string[] {
  const names: string[] = [];
  let seen = pageTextOf(flow.startSnapshot).toLowerCase();
  steps.forEach((step, index) => {
    const typed = typedText(step);
    if (typed !== undefined) {
      const isNew = (name: string): boolean =>
        canBeName(name) && !seen.includes(name.toLowerCase()) && !names.some((own) => wholeWords([own]).test(name));
      if (canBeName(typed) && !names.includes(typed) && names.some((own) => looksAlike(own, typed))) names.push(typed);
      else names.push(...shownAfterWrite(typed, steps.slice(index), flow.startUrl).filter(isNew));
    }
    if (step.result) seen += `\n${pageTextOf(step.result.snapshot).toLowerCase()}`;
  });
  return names;
}

/** What a step types into a field or a dialog, unless it is to look for something. */
function typedText({ toolCall, error }: NamedStep): string | undefined {
  if (!toolCall || error) return undefined;
  const { name, input } = toolCall;
  if (name === 'handleDialog') return typeof input.text === 'string' ? input.text.trim() : undefined;
  if (name !== 'fill' || SEARCH_FIELD.test(String(input.locator))) return undefined;
  return typeof input.value === 'string' ? input.value.trim() : '';
}

/** Whether two names differ only in letter case, accents or spaces, so that people read them as the same. */
function looksAlike(one: string, other: string): boolean {
  const plain = (name: string): string =>
    name
      .normalize('NFKD')
      .replace(/[\p{M}\s]/gu, '')
      .toLowerCase();
  return plain(one) === plain(other);
}

/** How the application showed a typed value after a write went through: as it stands, in pieces, or not at all. */
function shownAfterWrite(typed: string, steps: readonly NamedStep[], startUrl: string): string[] {
  const firstWrite = steps.findIndex((step) => {
    const origins = flowOrigins(startUrl, step.result?.url ?? startUrl);
    return (step.network ?? []).some((entry) => isSuccessfulStateChange(entry, origins));
  });
  if (firstWrite < 0 || typed === '') return [];
  const results = steps.slice(firstWrite).flatMap(({ result }) => (result ? [result] : []));
  const pieces = piecesOf(typed, new Set(results.flatMap(({ snapshot }) => pageTextsOf(snapshot))));
  // An element around the pieces shows the whole value too, but a step can look for either.
  const isAllPieces = pieces.length > 0 && !/[\p{L}\p{N}]/u.test(typed.replaceAll(wholeWords(pieces, 'gu'), ''));
  if (isAllPieces) return pieces;
  if (results.some(({ snapshot }) => pageTextOf(snapshot).includes(typed))) return [typed];
  if (pieces.length > 0) return pieces;
  // The text of a checked element joins what its parts say.
  const checked = results.flatMap(({ expectation }) =>
    expectation?.status === 'met' ? (expectation.matchedText ?? []) : [],
  );
  return checked.some((text) => text.includes(typed)) ? [typed] : [];
}

/** The texts of a page that are whole words of the typed value and not all of it, in its order, the longest ones only. */
function piecesOf(typed: string, texts: ReadonlySet<string>): string[] {
  // An address, a file name or an e-mail address stays one name: a letter more inside it can make it invalid.
  if (!/\s/.test(typed) || findCredentialReferences(typed).length > 0 || containsRedactedValue(typed)) return [];
  const found = [...texts].filter((text) => text !== typed && canBeName(text) && wholeWords([text]).test(typed));
  return found
    .filter((text) => !found.some((other) => other !== text && other.includes(text)))
    .sort((left, right) => typed.indexOf(left) - typed.indexOf(right))
    .slice(0, MAX_PIECES);
}

/** Finds the texts, the longest first, but not inside a longer word: "Test" is not a part of "Latest". */
function wholeWords(texts: readonly string[], flags = 'u'): RegExp {
  const longestFirst = [...texts].sort((left, right) => right.length - left.length).map(escapeRegExp);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join('|')})(?![\\p{L}\\p{N}])`, flags);
}

/** Marks every occurrence of the names in a text, also where a locator or a snapshot has escaped their quotes. */
function nameMarker(names: readonly string[]): (text: string) => string {
  const fresh = new Map<string, string>();
  const escapeQuotes = (text: string): string => text.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  for (const name of names) {
    fresh.set(name, freshName(name));
    fresh.set(escapeQuotes(name), escapeQuotes(freshName(name)));
  }
  const pattern = wholeWords([...fresh.keys()], 'gu');
  return (text) => text.replace(pattern, (found) => fresh.get(found)!);
}

/**
 * The same steps with the varying part of the flow's own names marked, wherever a step types or looks for them. Two
 * kinds of step say which record they mean without its name, and are told it: a link found by its address, which carries
 * the id of the record from the explored run, and a check of an element the application shows once per record.
 */
export function withFreshNames<Step extends NamedStep>(steps: readonly Step[], names: readonly string[]): Step[] {
  if (names.length === 0) return [...steps];
  const mark = nameMarker(names);
  const snapshots: string[] = [];
  return steps.map((step) => {
    const marked = { ...step };
    if (step.toolCall) {
      let input = mapStrings(step.toolCall.input, mark);
      if (typeof input.locator === 'string') input = { ...input, locator: linkByName(input.locator, snapshots) };
      const expectation = step.result?.expectation;
      if (step.toolCall.name === 'verifyExpectation' && expectation?.status === 'met') {
        input = { ...input, ...checkOfOwnRecord(input, expectation.matchedText?.map(mark), names.map(freshName)) };
      }
      marked.toolCall = { ...step.toolCall, input };
    }
    if (step.result) {
      const { expectation } = step.result;
      marked.result = {
        ...step.result,
        snapshot: mark(step.result.snapshot),
        ...(expectation
          ? {
              expectation: {
                ...expectation,
                locator: marked.toolCall?.input.locator as string | undefined,
                value: marked.toolCall?.input.value as string | undefined,
              },
            }
          : {}),
      };
      snapshots.push(marked.result.snapshot);
    }
    return marked;
  });
}

/** `a[href="/tasks/7"]` as the link the last page that had it called by one of the flow's own names. */
function linkByName(locator: string, snapshots: readonly string[]): string {
  const href = /^a\[href="([^"]+)"\](?: >> nth=0)?$/.exec(locator)?.[1];
  if (!href) return locator;
  for (const snapshot of [...snapshots].reverse()) {
    const links = linksOf(snapshot);
    const link = links.find((candidate) => candidate.href === href);
    if (!link) continue;
    // A quote in the name has no reading in the generated `getByRole`.
    if (!link.name.includes(FRESH) || link.name.includes('"')) return locator;
    const sameName = links.filter((candidate) => candidate.name === link.name);
    const nth = sameName.length > 1 ? ` >> nth=${sameName.indexOf(link)}` : '';
    return `role=link[name="${link.name}"]${nth}`;
  }
  return locator;
}

function linksOf(snapshot: string): Array<{ name: string; href: string }> {
  const lines = accessibilityTreeOf(snapshot).split('\n');
  return lines.flatMap((line, index) => {
    const name = /^\s*- '?link "((?:[^"\\]|\\.)*)"/.exec(line)?.[1];
    const href = /^\s*- \/url: (.+)$/.exec(lines[index + 1] ?? '')?.[1];
    return name !== undefined && href !== undefined
      ? [{ name: name.replaceAll('\\"', '"').replaceAll('\\\\', '\\'), href: href.replace(/^"(.*)"$/, '$1') }]
      : [];
  });
}

const CHECKS_OF_PRESENT_ELEMENTS = new Set(['visible', 'appeared', 'stayed', 'containsText', 'count']);

/** Narrows a check whose every element showed one of the flow's own names, unless the locator already says which. */
function checkOfOwnRecord(
  input: Record<string, unknown>,
  matchedText: readonly string[] | undefined,
  freshNames: readonly string[],
): { locator?: string } {
  const { locator, assertion } = input;
  if (typeof locator !== 'string' || !CHECKS_OF_PRESENT_ELEMENTS.has(String(assertion)) || !matchedText?.length)
    return {};
  // A position or a page region already picks one element, whatever else the application holds.
  if (locator.includes(FRESH) || /\bnth=/.test(locator) || /^(?:main|body|html|role=main)$/.test(locator)) return {};
  const name = freshNames.find((candidate) => matchedText.every((text) => text.includes(candidate)));
  return name === undefined ? {} : { locator: withTextFilter(locator, name) };
}
