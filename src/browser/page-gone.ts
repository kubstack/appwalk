/** How Playwright says that a page went away, by a navigation, a crash or its end, while something was read from it. */
const PAGE_GONE = /Execution context was destroyed|has been closed|Target crashed|Frame was detached/;

/** Whether reading a page failed only because the page is no longer there, and not because the reading is at fault. */
export function isPageGone(error: unknown): boolean {
  return error instanceof Error && PAGE_GONE.test(error.message);
}
