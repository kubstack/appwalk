import type { Page } from 'playwright';
import { BUSY_PAGE_TIMEOUT_MS } from '../limits.js';
import type { StepResult } from '../types.js';
import { formatPageFaults, isBrokenPageFault, pageFaultsOf, type BrokenPageFault } from './page-faults.js';
import { OutOfTimeError, withinTime } from './time-limit.js';

/** How Playwright says that the process of a page crashed. */
const CRASHED = /\b(?:Page|Target) crashed\b/;

/**
 * What became of a page from which nothing can be read any more: it crashed, or it no longer answers. Undefined for a
 * page that does answer, and for one that was closed or lost its browser, since neither is a fault of the page.
 */
async function brokenPageFault(page: Page): Promise<BrokenPageFault | undefined> {
  try {
    await withinTime(
      page.evaluate(() => true),
      BUSY_PAGE_TIMEOUT_MS,
    );
    return undefined;
  } catch (error) {
    if (error instanceof OutOfTimeError) return 'frozen';
    return error instanceof Error && CRASHED.test(error.message) ? 'crashed' : undefined;
  }
}

/**
 * The observation of a page that crashed or froze, to be made when reading it or acting on it failed. It has the form of
 * every other observation, so the fault is recorded, repeated and compared like any other fault of a page. Undefined
 * when the failure had another reason.
 */
export async function observeBrokenPage(page: Page, lastAction?: string): Promise<StepResult | undefined> {
  const fault = await brokenPageFault(page);
  if (!fault) return undefined;
  const detail = lastAction && `The last action was: ${lastAction}.`;
  return { url: page.url(), snapshot: `${formatPageFaults([{ fault, detail }])}Accessibility tree:\n(none)` };
}

export function showsBrokenPage({ snapshot }: Pick<StepResult, 'snapshot'>): boolean {
  return pageFaultsOf(snapshot).some(({ fault }) => isBrokenPageFault(fault));
}
