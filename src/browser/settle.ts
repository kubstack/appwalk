import type { Page, Request } from 'playwright';
import { trackInFlight } from './in-flight.js';
import { isHeldBySimulation } from './network-simulation.js';

/** How long to let a page react by itself: a debounce, a transition, the first request. */
export const SETTLE_MS = 500;
/** How long a page may take to react to a text, as long as it has not asked for anything: a search often waits for the
 * end of the typing, by half a second or more. */
export const FILL_SETTLE_MS = 1000;
/** How much longer to wait for what it asked for. Until that has come, a page often still shows what was there before. */
export const ANSWER_TIMEOUT_MS = 2500;
/** No new request for this long counts as answered, so one that a response leads to is still caught. */
export const QUIET_MS = 100;
/** What a page is made of or shows, in Playwright's naming: a navigation, its data, and code or styles loaded late. An
 * image, a font or a stream that stays open does not hold back the rest of the page. */
export const CONTENT_TYPES: ReadonlySet<string> = new Set(['document', 'fetch', 'xhr', 'script', 'stylesheet']);

/**
 * Runs something that changes a page and waits until the page has got what it asked for in return, wherever that comes
 * from. Returns the sites that have not answered in time. A request that a persona delayed on purpose is not waited
 * for: what the page shows meanwhile is what the persona wants to see. `reactionMs` is for a change that a page may
 * react to later than usual; the first request ends that longer wait.
 */
export async function settle(
  page: Page,
  change: () => Promise<unknown>,
  reactionMs: number = SETTLE_MS,
): Promise<string[]> {
  const inFlight = trackInFlight(
    page.context(),
    (request) => CONTENT_TYPES.has(request.resourceType()) && !isHeldBySimulation(request),
  );
  try {
    await change();
    await page.waitForTimeout(SETTLE_MS);
    await inFlight.waitForFirst(reactionMs - SETTLE_MS);
    const unanswered = await inFlight.waitForIdle(ANSWER_TIMEOUT_MS, QUIET_MS);
    return [...new Set(unanswered.map((request: Request) => new URL(request.url()).origin))];
  } finally {
    inFlight.dispose();
  }
}
