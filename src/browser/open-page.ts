import { errors, type Page } from 'playwright';
import { isPageGone } from './page-gone.js';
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

/** What a gateway or a proxy answers in place of an application it cannot reach. The answer does not tell on which side
 * of it the fault is, so it says nothing about the application. A crash of the application itself is a 500. */
const UNREACHABLE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** The application did not open, so nothing could be tried on it. */
export class NotOpenedError extends Error {
  constructor(
    message: string,
    /** The page that did not open, which can be the one with the login. */
    readonly url: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** The page a run or a flow starts on did not open. */
export class StartPageNotOpenedError extends NotOpenedError {
  constructor(url: string, { reason, cause }: FailedAttempt) {
    super(`${url} did not open. ${reason}`, url, { cause });
  }
}

interface FailedAttempt {
  reason: string;
  /** Whether the next attempt may end differently. */
  mayPass: boolean;
  cause?: unknown;
}

/**
 * Opens the page a run or a flow starts on, and lets it load its content: what comes later would be taken for
 * something the first action did. One connection that broke or got no answer would otherwise end the whole run before its first
 * action. Only for these pages: when an action of a flow opens a page, a broken connection or an error of the server is
 * what the persona saw.
 */
export async function openStartPage(page: Page, url: string, retryDelaysMs = RETRY_DELAYS_MS): Promise<void> {
  await settle(page, () => openWithRetries(page, url, retryDelaysMs));
}

async function openWithRetries(page: Page, url: string, retryDelaysMs: readonly number[]): Promise<void> {
  for (const delay of [...retryDelaysMs, undefined]) {
    const failed = await tryToOpen(page, url);
    if (!failed) return;
    if (delay === undefined || !failed.mayPass) throw new StartPageNotOpenedError(url, failed);
    await page.waitForTimeout(delay);
  }
}

async function tryToOpen(page: Page, url: string): Promise<FailedAttempt | undefined> {
  try {
    const status = (await arrive(page, (options) => page.goto(url, options)))?.status();
    if (status === undefined || !UNREACHABLE_STATUSES.has(status)) return undefined;
    return {
      reason: `The answer was HTTP ${status}, which can come from the application or from the network on the way to it, such as a proxy.`,
      mayPass: true,
    };
  } catch (cause) {
    // A browser that is gone says nothing about the address.
    if (isPageGone(cause)) throw cause;
    const { message } = cause as Error;
    const [reason = ''] = message.replace(/^page\.goto: /, '').split('\n');
    return {
      reason,
      mayPass: cause instanceof errors.TimeoutError || BROKEN_CONNECTION.test(message),
      cause,
    };
  }
}
