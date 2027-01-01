import { ANSWER_TIMEOUT_MS, CONTENT_TYPES, FILL_SETTLE_MS, QUIET_MS, SETTLE_MS } from '../../browser/settle.js';

// Follows the rules of `settle`, so a check of the test looks at the page at the moment the run looked at it.
export const GENERATED_REQUESTS_HELPER = `import type { BrowserContext, Page, Request, Response } from 'playwright/test';

/** What a page is made of or shows. An image, a font or a stream that stays open does not hold back the rest. */
const CONTENT_TYPES = ${JSON.stringify([...CONTENT_TYPES])};

/** Follows what the pages of a test ask for, to tell when a page has got it. */
export class Requests {
  private readonly pending = new Set<Request>();
  private readonly keptBack = new Set<Request>();
  private readonly responses: Response[] = [];
  private lastActivityAt = Date.now();
  private sent = 0;

  constructor(context: BrowserContext) {
    this.watch(context);
  }

  watch(context: BrowserContext): void {
    context.on('request', (request) => {
      if (!CONTENT_TYPES.includes(request.resourceType())) return;
      this.pending.add(request);
      this.sent++;
      this.lastActivityAt = Date.now();
    });
    context.on('response', (response) => {
      const request = response.request();
      if (CONTENT_TYPES.includes(request.resourceType()) && !request.serviceWorker()) this.responses.push(response);
    });
    context.on('requestfinished', (request) => this.done(request));
    context.on('requestfailed', (request) => this.done(request));
  }

  /** Waits until the page has reacted to the last action and got what it asked for. A check that would hold on a page
   * that is still changing says nothing before that. After a text was filled in, a page that has not asked for anything
   * gets longer, as a search often waits for the end of the typing. */
  async settled(page: Page, { afterFill = false } = {}): Promise<void> {
    const sentBefore = this.sent;
    const reactionEnd = Date.now() + (afterFill ? ${FILL_SETTLE_MS} : ${SETTLE_MS});
    await page.waitForTimeout(${SETTLE_MS});
    while (Date.now() < reactionEnd && this.sent === sentBefore) await page.waitForTimeout(25);
    const deadline = Date.now() + ${ANSWER_TIMEOUT_MS};
    while (Date.now() < deadline && (this.awaitsAnswer() || Date.now() - this.lastActivityAt < ${QUIET_MS})) {
      await page.waitForTimeout(25);
    }
  }

  /** A request that the test keeps back on purpose is not waited for: what the page shows meanwhile is what the test
   * looks at. */
  held(request: Request): void {
    this.keptBack.add(request);
  }

  released(request: Request): void {
    this.keptBack.delete(request);
  }

  /** What the server of the application failed to answer since the page was opened: what belongs there may be missing. */
  serverErrorsOn(page: Page): string[] {
    const ofPage = this.responses.filter((response) => response.frame().page() === page);
    const opened = ofPage.findLastIndex(
      (response) => response.request().isNavigationRequest() && response.frame() === page.mainFrame(),
    );
    const { origin } = new URL(page.url());
    return ofPage
      .slice(Math.max(opened, 0))
      .filter((response) => response.status() >= 500 && new URL(response.url()).origin === origin)
      .map((response) => \`HTTP \${response.status()} \${response.url()}\`);
  }

  private awaitsAnswer(): boolean {
    return [...this.pending].some((request) => !this.keptBack.has(request));
  }

  private done(request: Request): void {
    if (this.pending.delete(request)) this.lastActivityAt = Date.now();
  }
}
`;
