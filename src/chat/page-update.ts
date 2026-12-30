import { framePathIn } from '../browser/frame-sections.js';

/** The page in an answer of the exploration, between the markers of `pageContent`. */
const PAGE = /<page_content>\n(URL: [\s\S]*?)\n<\/page_content>/;
/** Above this share of the page, the page itself is as short to read as what changed in it. */
const WORTH_SHORTENING = 0.6;
/** Unchanged lines kept around a change, to show where it is. */
const CONTEXT_LINES = 2;

const UNCHANGED = 'The page is unchanged.';
/** A note on what the action did, not on the page: it says something new even when it reads as the one before. */
const ACTION_NOTE = /^(?:Browser message: |Browser dialog: |File window: |Keyboard: |Download - |Still loading: )/;

export function pageIn(text: string): string | undefined {
  return PAGE.exec(text)?.[1];
}

/**
 * The answer with only what changed on the page since the one before, for an assistant that still has that one in its
 * conversation. A page is sent whole when most of it is new.
 */
export function shortenPage(text: string, previousPage: string | undefined): string {
  const page = pageIn(text);
  if (page === undefined || previousPage === undefined) return text;
  const changes = changedParts(previousPage, page);
  if (changes === '') return text.replace(PAGE, () => UNCHANGED);
  if (changes.length > page.length * WORTH_SHORTENING) return text;
  return text.replace(
    PAGE,
    () => `Only these parts of the page changed, the rest is as before:\n<page_content>\n${changes}\n</page_content>`,
  );
}

/** Each part of the page (its address with the accessibility tree, the interactive elements, the frames, what is
 * inside each frame, then notes on the action) is separated by an empty line and compared with the same part of the page before. The
 * section of a frame is found by the frame, because frames come and go. */
function changedParts(before: string, after: string): string {
  const partsBefore = before.split('\n\n');
  const sectionsBefore = new Map(partsBefore.map((part) => [framePathIn(part), part]));
  const changes = after.split('\n\n').flatMap((part, index) => {
    const path = framePathIn(part);
    return changedLines((path === undefined ? partsBefore[index] : sectionsBefore.get(path)) ?? '', part);
  });
  return changes.join('\n\n');
}

/** The lines from the first to the last one that differ, with where they are, or nothing when the part is the same. */
function changedLines(before: string, after: string): string[] {
  if (ACTION_NOTE.test(after)) return [after];
  if (before === after) return [];
  if (before === '') return [after];
  const [old, now] = [before.split('\n'), after.split('\n')];
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && old[head] === now[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail += 1;
  const removed = old.slice(head, old.length - tail);
  const from = Math.max(1, head - CONTEXT_LINES);
  const shown = now.slice(from, Math.min(now.length, now.length - tail + CONTEXT_LINES));
  return [
    [
      now[0]!,
      ...(from > 1 ? ['[lines before are unchanged]'] : []),
      ...shown,
      ...(tail > CONTEXT_LINES ? ['[lines after are unchanged]'] : []),
      ...(removed.length > 0
        ? [`[this replaces ${removed.length} line(s), the first was: ${removed[0]!.trim()}]`]
        : []),
    ].join('\n'),
  ];
}
