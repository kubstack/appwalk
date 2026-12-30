import type { Page } from 'playwright';

/** The name the source declares, which a generated test calls. */
export const PAGE_FITS_WIDTH_NAME = 'pageFitsWidth';

/** The name of the in-page function that finds the box which is too wide. */
const TOO_WIDE_BOX_NAME = 'tooWideBox';

/**
 * The source of an in-page function that finds what is wider than the room it has, so that the page scrolls sideways or
 * cuts off a text there: the page itself, or the box that takes its place. An application whose menu stays in view
 * often puts its main area into a box of its own, and people read the page in that box.
 *
 * Such a box is, holds or lies around the main area or the title, is at least half as high as the screen and is read
 * downwards. Anything else that scrolls or cuts in a box of its own, as a carousel, a board or a wide table does, is
 * not the page.
 */
const TOO_WIDE_BOX_SOURCE = `function ${TOO_WIDE_BOX_NAME}() {
  const TOLERANCE_PX = 2;
  const MIN_SHARE_OF_SCREEN = 0.5;
  const OWN_WIDTH = 'table, [role="grid"], [role="treegrid"], pre';
  const root = document.documentElement;
  // An image, a text file or a JSON answer opened by its address is not a page anyone laid out.
  if (document.contentType !== 'text/html' || !document.body) return undefined;
  // The viewport takes its overflow from the root element, or from the body when the root sets none.
  const rootOverflow = getComputedStyle(root).overflowX;
  const pageOverflow = rootOverflow === 'visible' ? getComputedStyle(document.body).overflowX : rootOverflow;
  if (isTooWide(root) && (!cuts(pageOverflow) || cutsText(root))) return root;
  return mainBoxes().find((box) => {
    const { overflowX } = getComputedStyle(box);
    if (overflowX === 'visible' || !isTooWide(box) || !isReadDownwards(box)) return false;
    return cuts(overflowX) ? cutsText(box) : textsIn(box).some((text) => !text.parentElement?.closest(OWN_WIDTH));
  });

  function isTooWide(box = root) {
    return box.scrollWidth > box.clientWidth + TOLERANCE_PX;
  }

  function cuts(overflow = '') {
    return overflow === 'hidden' || overflow === 'clip';
  }

  /** The main area and the title of the page, with every box around them up to the body. */
  function mainBoxes() {
    const boxes = new Set([root]);
    for (const part of Array.from(document.querySelectorAll('main, [role="main"], h1'))) {
      if (!part.checkVisibility({ visibilityProperty: true })) continue;
      for (let box = part; box !== document.body && box.parentElement; box = box.parentElement)
        if (box instanceof HTMLElement) boxes.add(box);
    }
    boxes.delete(root);
    return Array.from(boxes);
  }

  function isReadDownwards(box = root) {
    const seen = Math.min(box.clientHeight, innerHeight);
    return seen >= innerHeight * MIN_SHARE_OF_SCREEN && box.scrollHeight > seen + TOLERANCE_PX;
  }

  /** Whether the right edge of the box cuts a text. A decoration or a closed menu often waits beyond the edge. */
  function cutsText(box = root) {
    const edge = box === root ? root.clientWidth : box.getBoundingClientRect().left + box.clientLeft + box.clientWidth;
    return textsIn(box).some((text) => {
      const range = document.createRange();
      range.selectNodeContents(text);
      const crossesEdge = Array.from(range.getClientRects()).some(
        ({ left, right }) => left < edge - TOLERANCE_PX && right > edge + TOLERANCE_PX,
      );
      if (!crossesEdge) return false;
      let inner = text.parentElement;
      while (inner && inner !== box && inner !== document.body && getComputedStyle(inner).overflowX === 'visible')
        inner = inner.parentElement;
      return !inner || inner === box || inner === document.body;
    });
  }

  function textsIn(box = root) {
    const texts = [];
    const nodes = document.createTreeWalker(box === root ? document.body : box, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const text = nodes.currentNode;
      if (text.nodeValue?.trim() && text.parentElement?.checkVisibility({ visibilityProperty: true })) texts.push(text);
    }
    return texts;
  }
}`;

/**
 * The source of an in-page function that tells whether the page fits the width of the screen: it neither scrolls
 * sideways nor cuts off a text there.
 *
 * It is kept as source text for the reasons given at `SCROLL_ONE_SCREEN_SOURCE`, and follows the same rules.
 */
export const PAGE_FITS_WIDTH_SOURCE = `function ${PAGE_FITS_WIDTH_NAME}() {
  return ${TOO_WIDE_BOX_NAME}() === undefined;

${TOO_WIDE_BOX_SOURCE.replace(/^(?=.)/gm, '  ')}
}`;

/** Whether the page fits the width of the screen, as the `fitsWidth` check and its generated test ask too. */
export function pageFitsWidth(page: Page): Promise<boolean> {
  return page.evaluate<boolean>(`(${PAGE_FITS_WIDTH_SOURCE})()`);
}

/**
 * What makes the page wider than the screen: the outermost box, or the text, that runs past the right edge the
 * farthest, by the name a person would find it by. Nothing when the page fits.
 */
export async function describeOverflow(page: Page): Promise<string | undefined> {
  const tooWide = await page.evaluateHandle<Element | undefined>(`(${TOO_WIDE_BOX_SOURCE})()`);
  return tooWide.evaluate((box) => {
    if (!box) return undefined;
    const TOLERANCE_PX = 2;
    const MAX_NAME_CHARS = 60;
    const root = document.documentElement;
    const pageWidth = root.clientWidth;
    const isPage = box === root;
    const edge = isPage ? pageWidth : box.getBoundingClientRect().left + box.clientLeft + box.clientWidth;
    const past = box.scrollWidth - box.clientWidth;
    const farthest = Array.from((isPage ? document.body : box).children, stickingOut)
      .flat()
      .sort(byReach)[0];
    // A phone lays a page that is not made for it out wider than its screen, and shows it smaller.
    const laidOut = window.screen.width < pageWidth ? `, where the page is laid out ${pageWidth} px wide` : '';
    const screen = `On a screen ${Math.min(window.screen.width, pageWidth)} px wide${laidOut},`;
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
