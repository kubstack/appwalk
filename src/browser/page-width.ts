import type { Page } from 'playwright';

/** The name the source declares, which a generated test calls. */
export const PAGE_FITS_WIDTH_NAME = 'pageFitsWidth';

/**
 * The source of an in-page function that tells whether the page fits the width of the screen: it neither scrolls
 * sideways nor cuts off a text there. What scrolls or cuts in a box of its own, as a carousel does, is not the page.
 *
 * It is kept as source text for the reasons given at `SCROLL_ONE_SCREEN_SOURCE`, and follows the same rules.
 */
export const PAGE_FITS_WIDTH_SOURCE = `function ${PAGE_FITS_WIDTH_NAME}() {
  const TOLERANCE_PX = 2;
  const root = document.documentElement;
  const edge = root.clientWidth;
  // An image, a text file or a JSON answer opened by its address is not a page anyone laid out.
  if (document.contentType !== 'text/html' || root.scrollWidth <= edge + TOLERANCE_PX) return true;
  // The viewport takes its overflow from the root element, or from the body when the root sets none.
  const rootOverflow = getComputedStyle(root).overflowX;
  const overflow = rootOverflow === 'visible' && document.body ? getComputedStyle(document.body).overflowX : rootOverflow;
  if (overflow !== 'hidden' && overflow !== 'clip') return false;
  // A page that cannot scroll there cuts its content off. That is only wrong when a text is cut: a decoration or a
  // closed menu often waits beyond the edge.
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode;
    if (!text.nodeValue?.trim() || !text.parentElement?.checkVisibility({ visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const crossesEdge = Array.from(range.getClientRects()).some(
      ({ left, right }) => left < edge - TOLERANCE_PX && right > edge + TOLERANCE_PX,
    );
    if (!crossesEdge) continue;
    let box = text.parentElement;
    while (box && box !== document.body && getComputedStyle(box).overflowX === 'visible') box = box.parentElement;
    if (!box || box === document.body) return false;
  }
  return true;
}`;

/** Whether the page fits the width of the screen, as the `fitsWidth` check and its generated test ask too. */
export function pageFitsWidth(page: Page): Promise<boolean> {
  return page.evaluate<boolean>(`(${PAGE_FITS_WIDTH_SOURCE})()`);
}

/**
 * What makes the page wider than the screen: the outermost box, or the text, that runs past the right edge the
 * farthest, by the name a person would find it by. Nothing when the page fits.
 */
export function describeOverflow(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const TOLERANCE_PX = 2;
    const MAX_NAME_CHARS = 60;
    const root = document.documentElement;
    const edge = root.clientWidth;
    const past = root.scrollWidth - edge;
    if (!document.body || past <= TOLERANCE_PX) return undefined;
    const farthest = Array.from(document.body.children, stickingOut).flat().sort(byReach)[0];
    // A phone lays a page that is not made for it out wider than its screen, and shows it smaller.
    const laidOut = window.screen.width < edge ? `, where the page is laid out ${edge} px wide` : '';
    const screen = `On a screen ${Math.min(window.screen.width, edge)} px wide${laidOut},`;
    if (!farthest) return `${screen} it is ${Math.round(past)} px too wide.`;
    return `${screen} ${nameOf(farthest.element)} runs ${Math.round(farthest.reach - edge)} px past the right edge.`;

    // Helpers are declared below the return: the TypeScript loader marks each named function with a call to a helper
    // the page does not have, and a call placed after the return never runs.
    function byReach(one: { reach: number }, other: { reach: number }): number {
      return other.reach - one.reach;
    }

    /** The outermost elements in this part of the page that run past the edge. What a box of its own scrolls or cuts,
     * and what is fixed to the screen, does not widen the page. */
    function stickingOut(element: Element): Array<{ element: Element; reach: number }> {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.position === 'fixed') return [];
      const reach = Math.max(
        element.getBoundingClientRect().right,
        ...Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim())
          .map(textReach),
      );
      if (reach > edge + TOLERANCE_PX) return [{ element, reach }];
      return style.overflowX === 'visible' ? Array.from(element.children, stickingOut).flat() : [];
    }

    function textReach(text: Node): number {
      const range = document.createRange();
      range.selectNodeContents(text);
      return Math.max(0, ...Array.from(range.getClientRects(), ({ right }) => right));
    }

    function nameOf(element: Element): string {
      const title = element.querySelector('caption, h1, h2, h3, h4, h5, h6, legend, [role="heading"]');
      const text = [element.getAttribute('aria-label'), title?.textContent, (element as HTMLElement).innerText]
        .map((candidate) => candidate?.replace(/\s+/g, ' ').trim())
        .find(Boolean);
      if (!text) return `the element ${element.localName}${element.id ? `#${element.id}` : ''}`;
      return JSON.stringify(text.length > MAX_NAME_CHARS ? `${text.slice(0, MAX_NAME_CHARS - 1)}…` : text);
    }
  });
}
