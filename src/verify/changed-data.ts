import { accessibilityTreeOf, treeLineText } from '../browser/aria-snapshot.js';
import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import type { NetworkEntry } from '../evidence/recorder.js';
import type { StepResult } from '../types.js';

/**
 * A replay starts in a clean browser, but the application still holds what exploring changed: a task done once stays
 * done and money stays spent. Such a flow cannot be repeated, although nothing is wrong with it or the application.
 *
 * That a page differs does not show it, because a clock or a live counter differs every time. The order does: the
 * replay comes across a text that exploring saw only later, after something was saved. A value that moves on by itself
 * can still look the same, so this names a likely reason and not a certain one.
 */

type Page = Pick<StepResult, 'url' | 'snapshot'>;

/** A page of the exploration, with the requests of the step that led to it. */
export interface ExploredPage extends Page {
  network?: readonly NetworkEntry[];
}

/** A place on a page that said something else when the flow was repeated. */
export interface ChangedText {
  explored: string;
  replayed: string;
}

export interface ChangedData {
  /** Where it shows first: 0 is the page the flow starts on, n the one after its step n. */
  afterStep: number;
  url: string;
  texts: ChangedText[];
}

export interface ComparedPages {
  /** What exploring saw before this flow. */
  before: readonly Page[];
  /** The page the flow started on, then the one after each step that replay repeats. */
  explored: readonly ExploredPage[];
  /** What exploring saw after this flow. */
  after: readonly ExploredPage[];
  /** The pages of the replays that ran before this one, which change the application too. */
  earlierReplays: readonly Page[];
  /** The pages of `explored` in the replay, as far as it got. */
  replayed: readonly Page[];
  /** Names the flow gave to its own records. Replay gives them new ones, so the old ones are not in its way. */
  ownNames: readonly string[];
}

/** This many are enough to recognize what changed. */
const MAX_TEXTS = 3;

/** The first page of a replay that shows what exploring, or a replay before it, has changed. */
export function findChangedData(pages: ComparedPages): ChangedData | undefined {
  const { before, explored, after, earlierReplays, replayed, ownNames } = pages;
  const alreadySeen = new Set(before.flatMap(pageTextsOf));
  for (const [step, page] of replayed.entries()) {
    const original = explored[step];
    if (!original) return undefined;
    pageTextsOf(original).forEach((text) => alreadySeen.add(text));
    // Some applications tell their pages apart only by the query or the fragment, so the whole address counts.
    if (original.url !== page.url) continue;
    const later = [...pagesAfterWrite([...explored.slice(step + 1), ...after]), ...earlierReplays];
    const seenLater = new Set(later.flatMap(pageTextsOf));
    const shown = pageTextsOf(page);
    const texts = replacedTexts(pageTextsOf(original), shown).filter(
      (changed) =>
        seenLater.has(changed.replayed) &&
        !alreadySeen.has(changed.replayed) &&
        !shown.includes(changed.explored) &&
        !ownNames.some((name) => changed.replayed.includes(name)),
    );
    if (texts.length > 0) return { afterStep: step, url: page.url, texts: texts.slice(0, MAX_TEXTS) };
  }
  return undefined;
}

/** The pages from the first one on that came with a successful write: what changed before it, no flow has saved. */
function pagesAfterWrite(pages: readonly ExploredPage[]): readonly ExploredPage[] {
  const firstWrite = pages.findIndex(({ url, network = [] }) =>
    network.some((entry) => isSuccessfulStateChange(entry, flowOrigins(url, url))),
  );
  return firstWrite < 0 ? [] : pages.slice(firstWrite);
}

/** What the page says, without the symbols of icon fonts and the spaces around them. */
export function pageTextsOf({ snapshot }: Page): string[] {
  return accessibilityTreeOf(snapshot)
    .split('\n')
    .flatMap(
      (line) =>
        treeLineText(line)
          ?.replace(/[\p{Co}\s]+/gu, ' ')
          .trim() || [],
    );
}

/** The texts that stand in the place of others, both read from top to bottom. */
export function replacedTexts(explored: readonly string[], replayed: readonly string[]): ChangedText[] {
  const common = commonLengths(explored, replayed);
  const changes: ChangedText[] = [];
  let [left, right] = [0, 0];
  while (left < explored.length && right < replayed.length) {
    if (explored[left] === replayed[right]) {
      left += 1;
      right += 1;
      continue;
    }
    const [removed, added]: [string[], string[]] = [[], []];
    while (left < explored.length || right < replayed.length) {
      if (left < explored.length && right < replayed.length && explored[left] === replayed[right]) break;
      if (
        right >= replayed.length ||
        (left < explored.length && common[left + 1]![right]! >= common[left]![right + 1]!)
      )
        removed.push(explored[left++]!);
      else added.push(replayed[right++]!);
    }
    removed.slice(0, added.length).forEach((text, index) => changes.push({ explored: text, replayed: added[index]! }));
  }
  return changes;
}

/** For every pair of positions, how many texts the rest of both pages has in common, in the same order. */
function commonLengths(left: readonly string[], right: readonly string[]): Uint16Array[] {
  const table = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let row = left.length - 1; row >= 0; row -= 1)
    for (let column = right.length - 1; column >= 0; column -= 1)
      table[row]![column] =
        left[row] === right[column]
          ? table[row + 1]![column + 1]! + 1
          : Math.max(table[row + 1]![column]!, table[row]![column + 1]!);
  return table;
}
