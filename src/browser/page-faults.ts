import type { Page } from 'playwright';
import { describeBrokenWords } from './broken-words.js';
import { textsOf } from './element-text.js';
import { describeOverflow, pageFitsWidth } from './page-width.js';
import { serverErrorStatus } from './server-error.js';

/**
 * What is wrong with a page whatever the application is for: the server failed to make it (`server-error`), it is wider
 * than the screen (`wide`), it shows nothing at all (`blank`), its header and menus are there but nothing where its
 * content belongs (`no-content`), it shows what is left when its code fails to make a value, such as "$NaN"
 * (`broken-value`), it breaks a word or a number in the middle (`broken-word`), or it cannot be used any more because it
 * crashed (`crashed`) or no longer answers (`frozen`).
 */
export type PageFault =
  'server-error' | 'wide' | 'blank' | 'no-content' | 'broken-value' | 'broken-word' | BrokenPageFault;

/** The faults that end what is done on a page. No page tells them of itself, see `observeBrokenPage`. */
export type BrokenPageFault = 'crashed' | 'frozen';

export function isBrokenPageFault(fault: PageFault): fault is BrokenPageFault {
  return fault === 'crashed' || fault === 'frozen';
}

/** A fault as it was seen on one page, with what was measured about it. */
export interface SeenPageFault {
  fault: PageFault;
  /** A sentence of its own, such as which part of the page runs past the edge, or the status of the server. */
  detail?: string;
}

/** Opens the line at the top of the observation of a page with a fault, before what was measured. The agent reads that
 * line, and so does `pageFaultsOf`. */
const FAULT_NOTES: Record<PageFault, string> = {
  'server-error': 'Server: the application failed to make this page.',
  wide: 'Layout: the page is wider than its own viewport (its content runs past the right edge).',
  blank: 'Content: the page shows nothing at all.',
  'no-content': 'Content: the main area of the page shows nothing.',
  'broken-value': 'Value: the page shows NaN, [object Object] or Invalid Date where a value belongs.',
  'broken-word': 'Text: the page breaks a word or a number in the middle.',
  crashed: 'Page: the page crashed.',
  frozen: 'Page: the page stopped responding.',
};

/** How the line of a fault begins, which is how the agent names it when it reports the same. */
export const FAULT_LABELS = ['Server', 'Layout', 'Content', 'Value', 'Text', 'Page'] as const;
export type FaultLabel = (typeof FAULT_LABELS)[number];

export function faultLabelOf(fault: PageFault): FaultLabel {
  return FAULT_LABELS.find((label) => FAULT_NOTES[fault].startsWith(`${label}:`))!;
}

export const PAGE_FAULTS = Object.keys(FAULT_NOTES) as PageFault[];

export function formatPageFaults(faults: readonly SeenPageFault[]): string {
  return faults.map(({ fault, detail }) => `${[FAULT_NOTES[fault], detail].filter(Boolean).join(' ')}\n\n`).join('');
}

/** The faults an observation opens with. Only its head is read: everything below is the page's own text. */
export function pageFaultsOf(snapshot: string): SeenPageFault[] {
  const head = snapshot.split('Accessibility tree:\n', 1)[0]!.split('\n');
  return PAGE_FAULTS.flatMap((fault): SeenPageFault[] => {
    const line = head.find((candidate) => candidate.startsWith(FAULT_NOTES[fault]));
    if (line === undefined) return [];
    const detail = line.slice(FAULT_NOTES[fault].length).trim();
    return [detail ? { fault, detail } : { fault }];
  });
}

const SETTLE_MS = 1000;

/** Whether a text has the form of a value that failed. Someone who typed it is not shown a fault of the page. */
export const BROKEN_VALUE_TEXT = /\bNaN\b|\[object Object\]|Invalid Date/;

export async function detectPageFaults(page: Page): Promise<PageFault[]> {
  const faults = await readPageFaults(page);
  if (!faults.includes('broken-value') && !faults.includes('broken-word')) return faults;
  // A page may show such a value for a moment, until the data it is counted from has come, and break a word while a
  // menu opens or a font loads.
  await page.waitForTimeout(SETTLE_MS);
  return readPageFaults(page);
}

/** The faults of the page, with what is behind each one where that can be measured. */
export async function observePageFaults(page: Page): Promise<SeenPageFault[]> {
  const faults = await detectPageFaults(page);
  return Promise.all(
    faults.map(async (fault) => {
      const detail = await measuredDetail(page, fault);
      return detail ? { fault, detail } : { fault };
    }),
  );
}

async function measuredDetail(page: Page, fault: PageFault): Promise<string | undefined> {
  if (fault === 'wide') return describeOverflow(page);
  if (fault === 'broken-word') return describeBrokenWords(page);
  if (fault !== 'server-error') return undefined;
  const status = await serverErrorStatus(page);
  return status === undefined ? undefined : `The server answered HTTP ${status}.`;
}

async function readPageFaults(page: Page): Promise<PageFault[]> {
  // Whatever else is wrong with such a page comes from the same failure.
  if ((await serverErrorStatus(page)) !== undefined) return ['server-error'];
  const fits = await pageFitsWidth(page);
  const breaksWords = (await describeBrokenWords(page)) !== undefined;
  return [
    ...(fits ? [] : (['wide'] as const)),
    ...(await readContentFaults(page)),
    ...(breaksWords ? (['broken-word'] as const) : []),
  ];
}

function readContentFaults(page: Page): Promise<PageFault[]> {
  return page.evaluate(() => {
    // An image, a text file or a JSON answer opened by its address is not a page anyone laid out.
    if (document.contentType !== 'text/html') return [];
    const faults: Array<'blank' | 'no-content' | 'broken-value'> = [];
    // A router may keep the page it left in the document, hidden as a whole: its main area is not the one of this page.
    const mains = Array.from(document.querySelectorAll('main, [role="main"]')).filter(isRendered);
    if (!document.body || !showsSomething(document.body)) faults.push('blank');
    else if (mains.length > 0 && !mains.some(showsSomething)) faults.push('no-content');
    if (document.body && showsBrokenValue()) faults.push('broken-value');
    return faults;

    // Helpers are declared below the return: the TypeScript loader marks each named function with a call to a helper
    // the page does not have, and a call placed after the return never runs.
    function showsBrokenValue(): boolean {
      const fields = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="password"])'));
      if (fields.some((field) => field.checkVisibility() && isBrokenValue((field as HTMLInputElement).value, field)))
        return true;
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const element = texts.currentNode.parentElement;
        if (!element || !isBrokenValue(texts.currentNode.nodeValue ?? '', element)) continue;
        if (isRendered(element) && getComputedStyle(element).visibility === 'visible') return true;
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

    /** Whether an area shows anything, or is about to. In doubt it does: a wrong "nothing" would be a false alarm. */
    function showsSomething(area: Element): boolean {
      if (area.getAnimations({ subtree: true }).some((animation) => animation.playState === 'running')) return true;
      return showsContent(area);
    }

    function showsContent(element: Element): boolean {
      const style = getComputedStyle(element);
      // Nothing that is measured or set on a box says anything about an element without one.
      if (style.display === 'contents') return showsInside(element);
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
      }
      // Text hidden for everyone but a screen reader sits in a box of one pixel that clips it.
      if (!hasSize && style.overflow !== 'visible') return false;
      return showsInside(element);
    }

    function showsInside(element: Element): boolean {
      return showsOwnText(element) || [...(element.shadowRoot?.children ?? []), ...element.children].some(showsContent);
    }

    /** A text is measured where it is drawn: it also shows out of a box of no size, or without a box around it. */
    function showsOwnText(element: Element): boolean {
      if (getComputedStyle(element).visibility !== 'visible') return false;
      return Array.from(element.childNodes).some((node) => {
        if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue?.trim()) return false;
        const range = document.createRange();
        range.selectNodeContents(node);
        const { width, height } = range.getBoundingClientRect();
        return width > 1 && height > 1;
      });
    }

    /** `checkVisibility` takes an element without a box of its own (`display: contents`) for a hidden one. */
    function isRendered(element: Element): boolean {
      if (getComputedStyle(element).display !== 'contents') return element.checkVisibility();
      return element.parentElement !== null && isRendered(element.parentElement);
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

/** Whether the page shows nothing where something belongs, which it may still do while it is loading. */
export const isEmptyFault = (fault: PageFault): boolean => fault === 'blank' || fault === 'no-content';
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
  const texts = await textsOf(messages.filter({ visible: true }));
  return texts.some((text) => text.trim() !== '');
}
