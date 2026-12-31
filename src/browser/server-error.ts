import type { Page } from 'playwright';

/** The status with which the server failed to make the page that is open now (500 and above), or undefined when it made it. */
export async function serverErrorStatus(page: Page): Promise<number | undefined> {
  const status = await pageErrorStatus(page);
  return status !== undefined && status >= 500 ? status : undefined;
}

/**
 * The error (400 and above) the server answered the page that is open now with, or undefined when there was none. Only the page's own document counts: what a page does about a failed request of its scripts is up to the page.
 */
export function pageErrorStatus(page: Page): Promise<number | undefined> {
  return page.evaluate(() => {
    // A JSON answer opened by its address is not a page. `simulateFailure` answers with JSON too, so a failure that
    // Appwalk staged is never taken for one of the application.
    if (document.contentType === 'application/json') return undefined;
    const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    // A browser that does not tell the status leaves it undefined, and then nothing is said about the page.
    if (!navigation || !(navigation.responseStatus >= 400)) return undefined;
    // An application may have gone on to another page of its own without asking the server for it.
    return new URL(navigation.name).pathname === location.pathname ? navigation.responseStatus : undefined;
  });
}
