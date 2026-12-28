import { pageFaultsOf, type PageFault } from '../browser/page-faults.js';
import type { StepResult } from '../types.js';

/** A page on which a fault was seen. */
export interface PageFaultSighting {
  fault: PageFault;
  url: string;
}

type SeenPage = Pick<StepResult, 'url' | 'snapshot'>;

/** One page of the application, whichever record it shows: `/tasks/7` and `/tasks/8` have one layout to repair. */
function pageKey({ fault, url }: PageFaultSighting): string {
  const page = URL.canParse(url) ? new URL(url).origin + new URL(url).pathname : url;
  const kind = fault === 'blank' || fault === 'no-content' ? 'empty' : fault;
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
 * shares the cause with the pages after it (a header that is too wide), so it speaks for them.
 */
export function pageFaultSightings(start: SeenPage, steps: readonly SeenPage[]): PageFaultSighting[] {
  const startsWide = pageFaultsOf(start.snapshot).includes('wide');
  const sightings = [start, ...steps].flatMap(({ url, snapshot }, position) =>
    sameSite(url, start.url)
      ? pageFaultsOf(snapshot)
          .filter((fault) => fault !== 'wide' || !startsWide || position === 0)
          .map((fault) => ({ fault, url }))
      : [],
  );
  return sightings.filter((sighting, index) => sightings.findIndex((other) => samePage(sighting, other)) === index);
}

export function describePageFault({ fault, url }: PageFaultSighting): string {
  const page = URL.canParse(url) ? new URL(url).pathname : url;
  switch (fault) {
    case 'wide':
      return `The page ${page} is wider than the screen: its content runs past the right edge.`;
    case 'broken-value':
      return `The page ${page} shows NaN, [object Object] or Invalid Date where a value belongs.`;
    case 'blank':
      return `The page ${page} stays blank, without a message that says why.`;
    case 'no-content':
      return `The page ${page} stays empty after an error, without a message that says why.`;
  }
}
