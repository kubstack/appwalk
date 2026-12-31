import { isBrokenPageFault, isEmptyFault, pageFaultsOf, type SeenPageFault } from '../browser/page-faults.js';
import { BUSY_PAGE_TIMEOUT_MS } from '../limits.js';
import type { StepResult } from '../types.js';

/** A page on which a fault was seen. */
export interface PageFaultSighting extends SeenPageFault {
  url: string;
}

type SeenPage = Pick<StepResult, 'url' | 'snapshot'>;

/** One page of the application, whichever record it shows: `/tasks/7` and `/tasks/8` have one layout to repair. */
export function pageKey({ fault, url }: PageFaultSighting): string {
  const page = URL.canParse(url) ? new URL(url).origin + new URL(url).pathname : url;
  // One endless calculation freezes a page, or crashes it once the memory runs out.
  const kind = isEmptyFault(fault) ? 'empty' : isBrokenPageFault(fault) ? 'broken' : fault;
  return `${kind} ${page.replace(/\d+/g, '#')}`;
}

export function samePage(left: PageFaultSighting, right: PageFaultSighting): boolean {
  return pageKey(left) === pageKey(right);
}

/** Whether both addresses are on one site: what is wrong with a page the application links to is not its own fault. */
function sameSite(left: string, right: string): boolean {
  return URL.canParse(left) && URL.canParse(right) && new URL(left).origin === new URL(right).origin;
}

/**
 * The faults of the pages a flow went through, each page once. A start page that is already too wide most often
 * shares the cause with the pages after it (a header that is too wide), so it speaks for them. So does one that breaks
 * the same words.
 */
export function pageFaultSightings(start: SeenPage, steps: readonly SeenPage[]): PageFaultSighting[] {
  const startFaults = pageFaultsOf(start.snapshot);
  const isOnStart = ({ fault, detail }: SeenPageFault): boolean =>
    startFaults.some(
      (seen) => seen.fault === fault && (fault === 'wide' || (fault === 'broken-word' && seen.detail === detail)),
    );
  const sightings = [start, ...steps].flatMap(({ url, snapshot }, position) =>
    sameSite(url, start.url)
      ? pageFaultsOf(snapshot)
          .filter((seen) => position === 0 || !isOnStart(seen))
          .map((seen) => ({ ...seen, url }))
      : [],
  );
  return sightings.filter((sighting, index) => sightings.findIndex((other) => samePage(sighting, other)) === index);
}

/** The same in one text. */
export function tellPageFault(sighting: PageFaultSighting): string {
  const { title, summary } = describePageFault(sighting);
  return `${title}. ${summary}`;
}

/** The fault in the words of the report: what is wrong, then more about it. */
export function describePageFault({ fault, url, detail }: PageFaultSighting): { title: string; summary: string } {
  const page = URL.canParse(url) ? new URL(url).pathname : url;
  switch (fault) {
    case 'server-error':
      return {
        title: `The page ${page} answers with a server error`,
        summary: detail ?? 'The server failed to make it.',
      };
    case 'wide':
      return {
        title: `The page ${page} is wider than the screen`,
        summary: detail ?? 'Its content runs past the right edge.',
      };
    case 'broken-value':
      return {
        title: `The page ${page} shows a broken value`,
        summary: 'It says NaN, [object Object] or Invalid Date where a value belongs.',
      };
    case 'broken-word':
      return {
        title: `The page ${page} breaks a word or a number in the middle`,
        summary: detail ?? 'A part of it is on the next line.',
      };
    case 'blank':
      return { title: `The page ${page} stays blank`, summary: 'There is no message that says why.' };
    case 'no-content':
      return {
        title: `The page ${page} stays empty after an error`,
        summary: 'There is no message that says why.',
      };
    case 'crashed':
      return {
        title: `The page ${page} crashed`,
        summary: ['The browser could not show it any more.', detail].filter(Boolean).join(' '),
      };
    case 'frozen':
      return {
        title: `The page ${page} stopped responding`,
        summary: [`It did not answer for ${BUSY_PAGE_TIMEOUT_MS / 1000} seconds.`, detail].filter(Boolean).join(' '),
      };
  }
}
