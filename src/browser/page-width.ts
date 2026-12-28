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
