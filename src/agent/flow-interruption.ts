import type { Page } from 'playwright';
import { observeBrokenPage } from '../browser/broken-page.js';
import type { StepResult } from '../types.js';
import { describePageFault, pageFaultSightings } from '../verify/page-fault-sightings.js';
import type { FlowEnding } from './active-flow.js';

/** A flow cannot go on, whatever its agent wants to do next: its page broke, or the whole browser is gone. */
export class FlowInterruption extends Error {
  constructor(
    /** The page that broke. Not set when the browser is gone, which is no fault of the application. */
    readonly brokenPage?: StepResult,
  ) {
    super(brokenPage ? 'The page crashed or stopped responding.' : 'The browser is gone.');
  }

  /** Whether an error only came from such an end. */
  static async behind(error: unknown, page: Page): Promise<FlowInterruption | undefined> {
    if (error instanceof FlowInterruption) return error;
    if (isBrowserGone(page)) return new FlowInterruption();
    const brokenPage = await observeBrokenPage(page);
    return brokenPage && new FlowInterruption(brokenPage);
  }

  /** How Appwalk itself completes the flow. The agent did not get to say what came of it. */
  ending(): FlowEnding {
    const { title } = this.describe();
    const summary = 'Nothing more could be done in this flow, so Appwalk ended it here.';
    return {
      toolCall: { id: 'interrupted', name: 'flowComplete', input: {} },
      input: { title, summary, outcome: 'not_tested' },
    };
  }

  /** What happened, for the log and for the agent, which has not heard of it yet. */
  tell(): string {
    const { title, summary } = this.describe();
    return `${title}. ${summary}`;
  }

  private describe(): { title: string; summary: string } {
    const [fault] = this.brokenPage ? pageFaultSightings(this.brokenPage, []) : [];
    if (fault) return describePageFault(fault);
    return {
      title: 'Cut short: the browser was gone',
      summary: 'That does not say that anything is wrong with the application.',
    };
  }
}

export function isBrowserGone(page: Page): boolean {
  return !page.context().browser()?.isConnected();
}
