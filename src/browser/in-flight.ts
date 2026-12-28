import type { BrowserContext, Request } from 'playwright';

const POLL_MS = 25;

/**
 * Counts the requests of one browser context that were sent after `trackInFlight` was called and have not yet
 * finished or failed. A response is recorded when it arrives, so a caller that reads the network right after an
 * action must first wait until the requests it caused have answered.
 */
export interface InFlightTracker {
  /** Requests sent since tracking began that have neither finished nor failed. */
  pending(): number;
  /**
   * Resolves once nothing is pending and nothing new has been sent for `quietMs` (a response may trigger a
   * follow-up request), or when `timeoutMs` has passed. Returns the number still pending at that point.
   */
  waitForIdle(timeoutMs: number, quietMs: number): Promise<number>;
  dispose(): void;
}

/** `counts` narrows it to some of the requests. */
export function trackInFlight(
  context: BrowserContext,
  counts: (request: Request) => boolean = () => true,
): InFlightTracker {
  const pending = new Set<Request>();
  let lastActivityAt = Date.now();
  const onRequest = (request: Request): void => {
    if (!counts(request)) return;
    pending.add(request);
    lastActivityAt = Date.now();
  };
  const onDone = (request: Request): void => {
    if (!pending.delete(request)) return;
    lastActivityAt = Date.now();
  };
  context.on('request', onRequest);
  context.on('requestfinished', onDone);
  context.on('requestfailed', onDone);

  return {
    pending: () => pending.size,
    async waitForIdle(timeoutMs, quietMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pending.size === 0 && Date.now() - lastActivityAt >= quietMs) break;
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      return pending.size;
    },
    dispose() {
      context.off('request', onRequest);
      context.off('requestfinished', onDone);
      context.off('requestfailed', onDone);
    },
  };
}
