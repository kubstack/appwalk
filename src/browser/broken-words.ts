import type { Page } from 'playwright';

/**
 * What a page shows of the words and numbers it breaks in the middle, as "$1,40" on one line and "0" on the next:
 * the first one with its parts, and how many more there are. Nothing when every one of them is whole.
 *
 * A false one would be a false alarm, so whatever may have to break is left out: an address, a code, a word too long
 * for a narrow place, a script written without spaces, and a word divided with a hyphen.
 */
export function describeBrokenWords(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const MAX_CHARS = 20;
    const MAX_SHARE_OF_SCREEN = 0.5;
    const WRITTEN = 'code, pre, samp, kbd, script, style, noscript, textarea, [contenteditable]';
    const WITHOUT_SPACES =
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
    // An amount may have a currency before it and a unit after it: "US$1,400", "$15.49/mo", "28.0%".
    const AMOUNT =
      /^(?:\p{L}{0,3}\p{Sc})?[^\p{L}\p{N}]*(\d+(?:[.,'’]\d+)*)[^\p{L}\p{N}]*(?:\p{L}{1,5}[^\p{L}\p{N}]*)?$/u;
    const WORDS = /^[^\p{L}\p{N}]*[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*[^\p{L}\p{N}]*$/u;
    // What is left out by its form alone, as "getElementById".
    const NAME_IN_CODE = /\p{Ll}\p{Lu}/u;

    const root = document.documentElement;
    if (document.contentType !== 'text/html' || !document.body) return undefined;
    const broken: Array<{ whole: string; parts: string[] }> = [];
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) broken.push(...brokenIn(texts.currentNode));
    const first = broken[0];
    if (!first) return undefined;
    const shown = first.parts.map((part) => JSON.stringify(part));
    const parts = `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
    const others = broken.length - 1;
    const more = others > 0 ? ` ${others} more ${others === 1 ? 'is' : 'are'} broken too.` : '';
    const screen = Math.min(window.screen.width, root.clientWidth);
    return `On a screen ${screen} px wide, ${JSON.stringify(first.whole)} is broken into ${parts}.${more}`;

    // Helpers are declared below the return: the TypeScript loader marks each named function with a call to a helper
    // the page does not have, and a call placed after the return never runs.
    function brokenIn(text: Node): Array<{ whole: string; parts: string[] }> {
      const element = text.parentElement;
      if (!element || !text.nodeValue?.trim() || element.closest(WRITTEN)) return [];
      if (linesOf(text, 0, text.nodeValue.length).length < 2) return [];
      const { writingMode, hyphens } = getComputedStyle(element);
      if (writingMode !== 'horizontal-tb') return [];
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return [];
      return Array.from(text.nodeValue.matchAll(/\S+/g)).flatMap(({ 0: whole, index }) => {
        const runs = runsOf(whole, hyphens === 'auto');
        const isBroken = runs.some(({ start, length }) => isBrokenRun(text, index + start, length));
        return isBroken ? [{ whole, parts: partsOf(text, index, whole) }] : [];
      });
    }

    /** The parts of a text between two spaces that nothing may divide. */
    function runsOf(whole: string, hyphenated: boolean): Array<{ start: number; length: number }> {
      const [, number] = AMOUNT.exec(whole) ?? [];
      if (number) return [{ start: whole.indexOf(number), length: number.length }];
      if (hyphenated || !WORDS.test(whole) || WITHOUT_SPACES.test(whole) || NAME_IN_CODE.test(whole)) return [];
      return Array.from(whole.matchAll(/[\p{L}\p{M}]+/gu), ({ 0: word, index }) => ({
        start: index,
        length: word.length,
      }));
    }

    function isBrokenRun(text: Node, start: number, length: number): boolean {
      if (length < 2 || length > MAX_CHARS) return false;
      const lines = linesOf(text, start, length);
      // One letter on each line is a sign written from top to bottom.
      if (lines.length < 2 || (length > 2 && lines.length === length)) return false;
      const width = lines.reduce((sum, line) => sum + line.width, 0);
      return width <= root.clientWidth * MAX_SHARE_OF_SCREEN && lines.every((line) => isInView(line, text));
    }

    /** One box for each line a part of a text is on. A large first letter stands beside the rest, not above it. */
    function linesOf(text: Node, start: number, length: number): DOMRect[] {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + length);
      const lines: DOMRect[] = [];
      for (const box of range.getClientRects()) {
        const last = lines.at(-1);
        if (box.width > 0 && (!last || box.top + box.height / 2 > last.bottom)) lines.push(box);
      }
      return lines;
    }

    function partsOf(text: Node, start: number, whole: string): string[] {
      const parts: string[] = [];
      let bottom = -Infinity;
      for (const { 0: letter, index } of whole.matchAll(/./gsu)) {
        const [box] = linesOf(text, start + index, letter.length);
        if (box && box.top + box.height / 2 > bottom) {
          parts.push('');
          bottom = box.bottom;
        }
        if (parts.length > 0) parts[parts.length - 1] += letter;
      }
      return parts;
    }

    /** Whether nothing cuts a line off: a closed side menu is often a box without a width that still holds its texts. */
    function isInView(line: DOMRect, text: Node): boolean {
      const [x, y] = [line.left + line.width / 2, line.top + line.height / 2];
      if (x + window.scrollX < 0 || y + window.scrollY < 0) return false;
      for (let box = text.parentElement; box && box !== document.body; box = box.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(box);
        const { left, right, top, bottom } = box.getBoundingClientRect();
        if (overflowX !== 'visible' && (x < left || x > right)) return false;
        if (/hidden|clip/.test(overflowY) && (y < top || y > bottom)) return false;
      }
      return true;
    }
  });
}
