import { ANSWER_TIMEOUT_MS, CONTENT_TYPES, QUIET_MS, SETTLE_MS } from '../../browser/settle.js';

// Follows the rules of `settle`, so a check of the test looks at the page at the moment the run looked at it.
export const GENERATED_REQUESTS_HELPER = `import type { BrowserContext, Page, Request } from 'playwright/test';

/** What a page is made of or shows. An image, a font or a stream that stays open does not hold back the rest. */
const CONTENT_TYPES = ${JSON.stringify([...CONTENT_TYPES])};

/** Follows what the pages of a test ask for, to tell when a page has got it. */
export class Requests {
  private readonly pending = new Set<Request>();
  private lastActivityAt = Date.now();

  constructor(context: BrowserContext) {
    this.watch(context);
  }

  watch(context: BrowserContext): void {
    context.on('request', (request) => {
      if (!CONTENT_TYPES.includes(request.resourceType())) return;
      this.pending.add(request);
      this.lastActivityAt = Date.now();
    });
    context.on('requestfinished', (request) => this.done(request));
    context.on('requestfailed', (request) => this.done(request));
  }

  /** Waits until the page has reacted to the last action and got what it asked for. A check that would hold on a page
   * that is still changing says nothing before that. */
  async settled(page: Page): Promise<void> {
    await page.waitForTimeout(${SETTLE_MS});
    const deadline = Date.now() + ${ANSWER_TIMEOUT_MS};
    while (Date.now() < deadline && (this.pending.size > 0 || Date.now() - this.lastActivityAt < ${QUIET_MS})) {
      await page.waitForTimeout(25);
    }
  }

  private done(request: Request): void {
    if (this.pending.delete(request)) this.lastActivityAt = Date.now();
  }
}
`;
