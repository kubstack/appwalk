import type { BrowserContext, Page } from 'playwright';

/**
 * The locators that have matched an element at some point in the current flow. An absence check ("hidden",
 * "count 0") is only evidence that something went away if what it names was there to begin with: a locator
 * with a typo, or one that never existed, is "hidden" and has "count 0" from the start.
 *
 * Kept per browser context, which is what a flow is: every flow, replay and variant replay gets a new one,
 * so nothing leaks from one flow to the next and no caller has to reset anything.
 */
const seenByContext = new WeakMap<BrowserContext, Set<string>>();

export function markLocatorSeen(page: Page, locator: string): void {
  const context = page.context();
  const seen = seenByContext.get(context) ?? new Set<string>();
  seen.add(locator);
  seenByContext.set(context, seen);
}

export function wasLocatorSeen(page: Page, locator: string): boolean {
  return seenByContext.get(page.context())?.has(locator) ?? false;
}
