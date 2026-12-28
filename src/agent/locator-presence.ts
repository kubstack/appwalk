import type { BrowserContext, Page } from 'playwright';
import { resolveLocator } from '../browser/locator.js';

/** What a flow has seen: the locators that matched an element, and the pages it went through. */
interface FlowSightings {
  locators: Set<string>;
  /** The HTML of the pages, each as it was just before an action, the oldest first. */
  pages: string[];
}

/** Enough for a flow; a longer one forgets its oldest pages. */
const MAX_PAGES = 40;
const MAX_PAGE_CHARS = 3_000_000;
const PAGE_READ_TIMEOUT_MS = 2_000;

/**
 * What was there at some point in the current flow. An absence check ("hidden", "count 0") is only evidence that
 * something went away if what it names was there to begin with: a locator with a typo, or one that never existed, is
 * "hidden" and has "count 0" from the start.
 *
 * Kept per browser context, which is what a flow is: every flow, replay and variant replay gets a new one,
 * so nothing leaks from one flow to the next and no caller has to reset anything.
 */
const sightingsByContext = new WeakMap<BrowserContext, FlowSightings>();

function sightingsOf(page: Page): FlowSightings {
  const context = page.context();
  const sightings = sightingsByContext.get(context) ?? { locators: new Set(), pages: [] };
  sightingsByContext.set(context, sightings);
  return sightings;
}

export function markLocatorSeen(page: Page, locator: string): void {
  sightingsOf(page).locators.add(locator);
}

/** Keeps the page as it is before an action, which may take away what a later check asks about. In memory only. */
export async function rememberPage(page: Page): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PAGE_READ_TIMEOUT_MS);
  });
  const html = await Promise.race([page.content().catch(() => undefined), timeout]);
  clearTimeout(timer);
  const { pages } = sightingsOf(page);
  if (html === undefined || html.length > MAX_PAGE_CHARS || html === pages.at(-1)) return;
  pages.push(html);
  if (pages.length > MAX_PAGES) pages.shift();
}

/**
 * Whether the locator matched an element in this flow. A check often names in its own words what a step reached another
 * way (it deleted the first row, then asks whether the note is gone), so a locator that no step used is looked up in
 * the pages the flow went through.
 */
export async function wasLocatorSeen(page: Page, locator: string): Promise<boolean> {
  const { locators, pages } = sightingsOf(page);
  if (locators.has(locator)) return true;
  const browser = page.context().browser();
  if (!browser || pages.length === 0) return false;
  // The kept pages are opened apart from the application: without its scripts and without the network.
  const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
  try {
    const keptPage = await context.newPage();
    for (const html of [...pages].reverse()) {
      await keptPage.setContent(html, { waitUntil: 'commit' });
      if ((await resolveLocator(keptPage, locator).count()) === 0) continue;
      locators.add(locator);
      return true;
    }
    return false;
  } finally {
    await context.close();
  }
}
