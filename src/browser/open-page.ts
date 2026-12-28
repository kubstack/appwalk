import { errors, type Page } from 'playwright';
import { settle } from './settle.js';

/** How long to wait before each further attempt. */
const RETRY_DELAYS_MS = [1_000, 3_000];

/** How much longer a page that is already there may go on loading. */
const LOAD_TIMEOUT_MS = 10_000;

/**
 * Carries out a navigation. A visitor uses a page as soon as it is there; one image, frame or script of another site that
 * never answers keeps it from ever being loaded, which is no reason to say that it did not open.
 */
export async function arrive<T>(
  page: Page,
  navigation: (options: { waitUntil: 'domcontentloaded' }) => Promise<T>,
  loadTimeoutMs = LOAD_TIMEOUT_MS,
): Promise<T> {
  const response = await navigation({ waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load', { timeout: loadTimeoutMs }).catch((error: unknown) => {
    if (!(error instanceof errors.TimeoutError)) throw error;
  });
  return response;
}

/** A connection that broke or never came up, in the words of Chromium, Firefox and WebKit. An address that does not
 * exist, a refused connection and a wrong certificate are not among them: those stay as they are. Chromium
 * may still be showing its own error page for the attempt before, which then interrupts the next one. */
const BROKEN_CONNECTION =
  /ERR_(?:CONNECTION_(?:CLOSED|RESET|ABORTED|TIMED_OUT)|EMPTY_RESPONSE|NETWORK_CHANGED|TIMED_OUT)|NS_ERROR_NET_(?:RESET|INTERRUPT|TIMEOUT|EMPTY_RESPONSE)|network connection was lost|interrupted by another navigation to "chrome-error:/i;

/**
 * Opens the page a run or a flow starts on, and lets it load its content: what comes later would be taken for
 * something the first action did. One connection that broke or got no answer would otherwise end the whole run before its first
 * action. Only for these pages: when an action of a flow opens a page, a broken connection is what the persona saw.
 */
export async function openStartPage(page: Page, url: string, retryDelaysMs = RETRY_DELAYS_MS): Promise<void> {
  await settle(page, () => openWithRetries(page, url, retryDelaysMs));
}

async function openWithRetries(page: Page, url: string, retryDelaysMs: readonly number[]): Promise<void> {
  for (const delay of retryDelaysMs) {
    try {
      await arrive(page, (options) => page.goto(url, options));
      return;
    } catch (error) {
      if (!(error instanceof errors.TimeoutError) && !BROKEN_CONNECTION.test(String(error))) throw error;
      await page.waitForTimeout(delay);
    }
  }
  await arrive(page, (options) => page.goto(url, options));
}
