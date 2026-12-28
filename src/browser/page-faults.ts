import type { Page } from 'playwright';

/**
 * What is wrong with a page whatever the application is for: it is wider than the screen (`wide`), it shows nothing at all
 * (`blank`), its header and menus are there but nothing where its content belongs (`no-content`), or it shows what is
 * left when its code fails to make a value, such as "$NaN" (`broken-value`).
 */
export type PageFault = 'wide' | 'blank' | 'no-content' | 'broken-value';

/** The line that opens the observation of a page with a fault. The agent reads it, and so does `pageFaultsOf`. */
const FAULT_NOTES: Record<PageFault, string> = {
  wide: 'Layout: the page is wider than its own viewport (its content runs past the right edge).',
  blank: 'Content: the page shows nothing at all.',
  'no-content': 'Content: the main area of the page shows nothing.',
  'broken-value': 'Value: the page shows NaN, [object Object] or Invalid Date where a value belongs.',
};

const PAGE_FAULTS = Object.keys(FAULT_NOTES) as PageFault[];

export function formatPageFaults(faults: readonly PageFault[]): string {
  return faults.map((fault) => `${FAULT_NOTES[fault]}\n\n`).join('');
}

/** The faults an observation opens with. Only its head is read: everything below is the page's own text. */
export function pageFaultsOf(snapshot: string): PageFault[] {
  const head = snapshot.split('Accessibility tree:\n', 1)[0]!.split('\n');
  return PAGE_FAULTS.filter((fault) => head.includes(FAULT_NOTES[fault]));
}

const BROKEN_VALUE_SETTLE_MS = 1000;

/** Whether a text has the form of a value that failed. Someone who typed it is not shown a fault of the page. */
export const BROKEN_VALUE_TEXT = /\bNaN\b|\[object Object\]|Invalid Date/;

export async function detectPageFaults(page: Page): Promise<PageFault[]> {
  const faults = await readPageFaults(page);
  if (!faults.includes('broken-value')) return faults;
  // A page may show such a value for a moment, until the data it is counted from has come.
  await page.waitForTimeout(BROKEN_VALUE_SETTLE_MS);
  return readPageFaults(page);
}

function readPageFaults(page: Page): Promise<PageFault[]> {
  return page.evaluate(() => {
    // An image, a text file or a JSON answer opened by its address is not a page anyone laid out.
    if (document.contentType !== 'text/html') return [];
    const faults: Array<'wide' | 'blank' | 'no-content' | 'broken-value'> = [];
    if (runsPastTheEdge()) faults.push('wide');
    const mains = Array.from(document.querySelectorAll('main, [role="main"]'));
    if (!document.body || !showsSomething(document.body)) faults.push('blank');
    else if (mains.length > 0 && !mains.some(showsSomething)) faults.push('no-content');
    if (document.body && showsBrokenValue()) faults.push('broken-value');
    return faults;

    // Helpers are declared below the return: the TypeScript loader marks each named function with a call to a helper
    // the page does not have, and a call placed after the return never runs.
    function runsPastTheEdge(): boolean {
      const TOLERANCE_PX = 2;
      const root = document.documentElement;
      if (root.scrollWidth <= root.clientWidth + TOLERANCE_PX) return false;
      // The viewport takes its overflow from the root element, or from the body when the root sets none.
      const rootOverflow = getComputedStyle(root).overflowX;
      const overflow =
        rootOverflow === 'visible' && document.body ? getComputedStyle(document.body).overflowX : rootOverflow;
      // A page that cannot scroll there cuts its content off. That is only wrong when a text is cut: a decoration or a
      // closed menu often waits beyond the edge.
      return (overflow !== 'hidden' && overflow !== 'clip') || cutsOffText(root.clientWidth, TOLERANCE_PX);
    }

    function showsBrokenValue(): boolean {
      const fields = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="password"])'));
      if (fields.some((field) => field.checkVisibility() && isBrokenValue((field as HTMLInputElement).value, field)))
        return true;
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const element = texts.currentNode.parentElement;
        if (!element || !isBrokenValue(texts.currentNode.nodeValue ?? '', element)) continue;
        if (element.checkVisibility({ visibilityProperty: true })) return true;
      }
      return false;
    }

    /** A text that speaks about such a value, as a programming guide does, is not one. */
    function isBrokenValue(text: string, element: Element): boolean {
      const value = text.trim();
      const written = 'code, pre, samp, kbd, script, style, noscript, textarea, [contenteditable]';
      if (element.closest(written)) return false;
      if (value.includes('[object Object]')) return true;
      // "Invalid Date" is also what a form says about a date it refuses.
      if (value === 'Invalid Date')
        return !element.closest('form, label, dialog, [role], [aria-live], [class*="error" i], [class*="invalid" i]');
      // Alone, with a currency, a unit or a separator: "NaN", "$NaN", "NaN %", "NaN:NaN", "NaN years".
      return /\p{Sc}\s?-?NaN\b|\bNaN\s?(?:\p{Sc}|%)|\bNaN[:/.-]NaN\b|^[-+]?NaN(?: \p{L}{1,12})?$/u.test(value);
    }

    function cutsOffText(edge: number, tolerance: number): boolean {
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode;
        if (!text.nodeValue?.trim() || !text.parentElement?.checkVisibility({ visibilityProperty: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        const crossesEdge = Array.from(range.getClientRects()).some(
          ({ left, right }) => left < edge - tolerance && right > edge + tolerance,
        );
        if (crossesEdge && !isInOwnBox(text.parentElement)) return true;
      }
      return false;
    }

    /** Whether something smaller than the page scrolls or cuts what is in it, as a carousel does. */
    function isInOwnBox(element: Element): boolean {
      for (let box: Element | null = element; box && box !== document.body; box = box.parentElement) {
        if (getComputedStyle(box).overflowX !== 'visible') return true;
      }
      return false;
    }

    /** Whether an area shows anything, or is about to. In doubt it does: a wrong "nothing" would be a false alarm. */
    function showsSomething(area: Element): boolean {
      if (area.getAnimations({ subtree: true }).some((animation) => animation.playState === 'running')) return true;
      return showsContent(area);
    }

    function showsContent(element: Element): boolean {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.opacity === '0') return false;
      if (isAside(element, style)) return false;
      const rect = element.getBoundingClientRect();
      const hasSize = rect.width > 1 && rect.height > 1;
      if (hasSize && style.visibility === 'visible') {
        const drawn = 'img, svg, canvas, video, iframe, object, embed, input, select, textarea, progress, meter';
        if (element.matches(drawn) || style.backgroundImage !== 'none') return true;
        if (element.matches('[aria-busy="true"], [role="progressbar"]')) return true;
        // A component that keeps its content to itself cannot be looked into.
        if (element.localName.includes('-') && !element.shadowRoot && !element.hasChildNodes()) return true;
        if (Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim()))
          return true;
      }
      // Text hidden for everyone but a screen reader sits in a box of one pixel that clips it.
      if (!hasSize && style.overflow !== 'visible') return false;
      return [...(element.shadowRoot?.children ?? []), ...element.children].some(showsContent);
    }

    /** What stands beside the content of a page: a "skip to content" link, or a small button floating over it. */
    function isAside(element: Element, style: CSSStyleDeclaration): boolean {
      if (element.matches('a[href^="#"]') && element.getBoundingClientRect().bottom <= 0) return true;
      const FLOATING_BUTTON_PX = 100;
      const rect = element.getBoundingClientRect();
      return (
        style.position === 'fixed' &&
        element.matches('button, a, [role="button"]') &&
        rect.width <= FLOATING_BUTTON_PX &&
        rect.height <= FLOATING_BUTTON_PX
      );
    }
  });
}

const POLL_MS = 250;
/** How long an application may take to put its content on a page it has just opened. */
const CONTENT_TIMEOUT_MS = 3000;
/** Longer than notifications stay on screen before they close themselves. */
const MESSAGE_TIMEOUT_MS = 15000;

const isEmptyFault = (fault: PageFault): boolean => fault === 'blank' || fault === 'no-content';
const isEmpty = (faults: readonly PageFault[]): boolean => faults.some(isEmptyFault);

/** Gives a page that shows nothing yet the time to show its content. */
export async function waitForContent(page: Page): Promise<void> {
  const deadline = Date.now() + CONTENT_TIMEOUT_MS;
  while (Date.now() < deadline && isEmpty(await readFaults(page))) await page.waitForTimeout(POLL_MS);
}

/**
 * The fault of a page that shows nothing and keeps showing nothing, or undefined when content arrives or a message
 * stays to say why there is none. A notification that closes itself leaves the user with an empty page.
 */
export async function lastingEmptyFault(page: Page): Promise<PageFault | undefined> {
  await waitForContent(page);
  const deadline = Date.now() + MESSAGE_TIMEOUT_MS;
  for (;;) {
    const fault = (await readFaults(page)).find(isEmptyFault);
    if (!fault || !(await showsMessage(page))) return fault;
    if (Date.now() >= deadline) return undefined;
    await page.waitForTimeout(POLL_MS);
  }
}

/** A page that is navigating away, crashed or closed cannot be read, and so has no fault to report. */
async function readFaults(page: Page): Promise<PageFault[]> {
  return readPageFaults(page).catch(() => []);
}

async function showsMessage(page: Page): Promise<boolean> {
  const messages = page.locator(
    '[role="alert"], [role="status"], [role="alertdialog"], [role="dialog"], dialog[open], [aria-live="polite"], [aria-live="assertive"]',
  );
  const texts = await messages.filter({ visible: true }).allInnerTexts();
  return texts.some((text) => text.trim() !== '');
}
