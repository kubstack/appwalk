import type { BrowserContext, ElementHandle, Frame, Locator, Page } from 'playwright';
import { expect } from 'playwright/test';
import { framesOfLocator, inFrames } from '../locator-syntax.js';
import type { DownloadedFile } from '../browser/downloaded-file.js';
import { textsOf } from '../browser/element-text.js';
import { answerOf, goesDeeper, withFramesIn } from '../browser/embedded-frames.js';
import { resolveLocator } from '../browser/locator.js';

/** What a flow has seen: the locators that matched an element, the pages it went through, and the files it downloaded. */
interface FlowSightings {
  locators: Set<string>;
  /** The pages, each as it was just before or after an action, the oldest first. */
  pages: KeptPage[];
  /** The oldest first. In memory only: a file can hold anything, and evidence keeps no more than the step showed. */
  files: DownloadedFile[];
  /** How many actions of the flow got through. */
  actions: number;
}

interface KeptPage {
  url: string;
  /** With `SHOWN` on every element that was visible: without its styles and scripts, the page cannot tell. */
  html: string;
  /** How many actions were done by then. */
  after: number;
}

const SHOWN = 'data-appwalk-shown';

/** Enough for a flow; a longer one forgets its oldest pages. */
const MAX_PAGES = 80;
const MAX_PAGE_CHARS = 3_000_000;
const PAGE_READ_TIMEOUT_MS = 2_000;

/**
 * What was there at some point in the current flow. An absence check ("hidden", "count 0") is only evidence that
 * something went away if what it names was there to begin with: a locator with a typo, or one that never existed, is
 * "hidden" and has "count 0" from the start.
 *
 * Kept per browser context: every flow, replay and variant replay starts in a new one, so nothing leaks from one flow to
 * the next and no caller has to reset anything. A flow that goes on in another context takes it along.
 */
const sightingsByContext = new WeakMap<BrowserContext, FlowSightings>();

function sightingsOf(page: Page): FlowSightings {
  const context = page.context();
  const sightings = sightingsByContext.get(context) ?? { locators: new Set(), pages: [], files: [], actions: 0 };
  sightingsByContext.set(context, sightings);
  return sightings;
}

export function markLocatorSeen(page: Page, locator: string): void {
  sightingsOf(page).locators.add(locator);
}

export function rememberFile(page: Page, file: DownloadedFile): void {
  sightingsOf(page).files.push(file);
}

/** The files the flow downloaded so far, the oldest first. */
export function downloadedFiles(page: Page): readonly DownloadedFile[] {
  return sightingsOf(page).files;
}

/** Counts an action that got through and keeps the page it left, which may be another one than it started on. */
export async function rememberAction(before: Page, after: Page): Promise<void> {
  const sightings = sightingsOf(before);
  sightings.actions += 1;
  sightingsByContext.set(after.context(), sightings);
  await rememberPage(after);
}

/** Keeps the page as it is, since the next action or time may take away what a later check asks about. In memory only. */
export async function rememberPage(page: Page): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PAGE_READ_TIMEOUT_MS);
  });
  const url = page.url();
  const html = await Promise.race([htmlOf(page.mainFrame()).catch(() => undefined), timeout]);
  clearTimeout(timer);
  const { pages, actions } = sightingsOf(page);
  if (html === undefined || html.length > MAX_PAGE_CHARS || html === pages.at(-1)?.html) return;
  pages.push({ url, html, after: actions });
  if (pages.length > MAX_PAGES) pages.shift();
}

/** A document with its visible frames in it, whatever site they come from. */
function htmlOf(document: Frame, depth = 0): Promise<string> {
  return withFramesIn(document, async (all) => {
    const inside = await Promise.all(
      all
        .filter(({ visible }) => visible && goesDeeper(depth))
        .map(async ({ element, frame }) => {
          const answers = await answerOf(frame, () => frame.evaluate(() => true));
          return { element, html: answers && (await htmlOf(frame, depth + 1).catch(() => undefined)) };
        }),
    );
    return document.evaluate(htmlWithShownMarked, {
      mark: SHOWN,
      inside: inside.filter((read): read is EmbeddedHtml => read.html !== undefined),
    });
  });
}

interface EmbeddedHtml {
  element: ElementHandle<Element>;
  html: string;
}

/** Runs in the page. The marks go on a copy in a document of its own, so the application neither sees them nor runs
 * anything for the copy. */
function htmlWithShownMarked({
  mark,
  inside,
}: {
  mark: string;
  inside: Array<{ element: Element; html: string }>;
}): string {
  const root = document.documentElement;
  const copy = document.implementation.createHTMLDocument('').importNode(root, true);
  const copies = [copy, ...copy.querySelectorAll('*')];
  [root, ...root.querySelectorAll('*')].forEach((element, index) => {
    const { width, height } = element.getBoundingClientRect();
    if (width > 0 && height > 0 && element.checkVisibility({ visibilityProperty: true }))
      copies[index]?.setAttribute(mark, '');
    const embedded = inside.find((frame) => frame.element === element);
    if (!embedded) return;
    copies[index]?.setAttribute('srcdoc', embedded.html);
    // Chromium crashes on a sandboxed frame in a page without scripts, and nothing runs in the copy anyway.
    copies[index]?.removeAttribute('sandbox');
  });
  return copy.outerHTML;
}

/**
 * Whether the locator matched an element in this flow. A check often names in its own words what a step reached another
 * way (it deleted the first row, then asks whether the note is gone), so a locator that no step used is looked up in
 * the pages the flow went through.
 */
export async function wasLocatorSeen(page: Page, locator: string): Promise<boolean> {
  const { locators, pages } = sightingsOf(page);
  if (locators.has(locator)) return true;
  const seen = await findInPages(page, locator, [...pages].reverse(), async (keptPage) =>
    (await resolveLocator(keptPage, locator).count()) > 0 ? true : undefined,
  );
  if (seen) locators.add(locator);
  return seen ?? false;
}

/** When and with what text an element was visible earlier in the flow. */
export interface EarlierSighting {
  /** How many actions were done by then. */
  after: number;
  texts: string[];
}

/** The first time the locator matched one visible element, with that text if one is given, after at least so many actions. */
export async function firstShown(
  page: Page,
  locator: string,
  { text, fromAction = 0 }: { text?: string; fromAction?: number } = {},
): Promise<EarlierSighting | undefined> {
  const pages = sightingsOf(page).pages.filter(({ after }) => after >= fromAction);
  return findInPages(page, locator, pages, async (keptPage, { after }) => {
    const shown = resolveLocator(keptPage, locator).and(
      resolveLocator(keptPage, inFrames(framesOfLocator(locator), `[${SHOWN}]`)),
    );
    if ((await shown.count()) !== 1) return undefined;
    if (text !== undefined && !(await containsText(shown, text))) return undefined;
    return { after, texts: await textsOf(shown) };
  });
}

/** How many elements the locator matched when the flow first had the page open that is open now, if that was kept. */
export function countAtFirst(page: Page, locator: string): Promise<number | undefined> {
  const first = sightingsOf(page).pages.find(({ url }) => url === page.url());
  return findInPages(page, locator, first ? [first] : [], (keptPage) => resolveLocator(keptPage, locator).count());
}

/** By the rule of the check itself. */
function containsText(locator: Locator, text: string): Promise<boolean> {
  return expect(locator)
    .toContainText(text, { timeout: 1 })
    .then(
      () => true,
      () => false,
    );
}

/** How long the frames of a kept page may take to open. They are part of it, so nothing is loaded. */
const KEPT_FRAMES_TIMEOUT_MS = 2_000;

/** The first answer about the locator that one of the kept pages gives. They are opened apart from the application:
 * without its scripts and without the network. */
async function findInPages<Answer>(
  page: Page,
  locator: string,
  pages: readonly KeptPage[],
  ask: (keptPage: Page, kept: KeptPage) => Promise<Answer | undefined>,
): Promise<Answer | undefined> {
  const browser = page.context().browser();
  if (!browser || pages.length === 0) return undefined;
  const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
  try {
    const keptPage = await context.newPage();
    const inFrame = framesOfLocator(locator).length > 0;
    for (const kept of pages) {
      await keptPage.setContent(kept.html, { waitUntil: 'commit' });
      if (inFrame) await keptPage.waitForLoadState('load', { timeout: KEPT_FRAMES_TIMEOUT_MS }).catch(() => undefined);
      const answer = await ask(keptPage, kept);
      if (answer !== undefined) return answer;
    }
    return undefined;
  } finally {
    await context.close();
  }
}
