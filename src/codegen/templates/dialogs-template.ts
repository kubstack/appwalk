import { LEAVE_PAGE_QUESTION } from '../../browser/dialog.js';

// Follows the rules of `DialogWatch`, so a dialog of the test gets the answer it got in the run.
export const GENERATED_DIALOGS_HELPER = `import { expect, type BrowserContext, type Dialog } from 'playwright/test';

const LEAVE_PAGE_QUESTION = ${JSON.stringify(LEAVE_PAGE_QUESTION)};

interface DialogAnswer {
  accept: boolean;
  /** For a dialog that asks for a text; without it, what the page filled in is kept. */
  text?: string;
}

/** Answers the dialogs the browser itself opens (alert, confirm, prompt, and the question before a page with unsaved
 * changes is left) and keeps what they said. */
export class Dialogs {
  private readonly messages: string[] = [];
  private prepared: { answer: DialogAnswer; after: number } | undefined;

  constructor(context: BrowserContext) {
    this.watch(context);
  }

  watch(context: BrowserContext): void {
    context.on('dialog', (dialog) => this.answer(dialog));
  }

  /** The answer for every dialog of the next action. */
  prepare(answer: DialogAnswer): void {
    this.prepared = { answer, after: this.messages.length };
  }

  /** Waits until the action has opened as many dialogs as it should, and ends the prepared answer. */
  async answered(count: number): Promise<void> {
    const after = this.prepared?.after ?? 0;
    await expect
      .poll(() => this.messages.length - after, { message: 'dialogs opened by the action' })
      .toBeGreaterThanOrEqual(count);
    this.prepared = undefined;
  }

  /** What every dialog so far said, one on a line. */
  said(): string {
    return this.messages.join('\\n');
  }

  private answer(dialog: Dialog): void {
    const isLeaving = dialog.type() === 'beforeunload';
    const { accept, text } = this.prepared?.answer ?? { accept: isLeaving || dialog.type() === 'alert' };
    this.messages.push(isLeaving ? LEAVE_PAGE_QUESTION : dialog.message().replace(/\\s+/g, ' ').trim());
    const typed = dialog.type() === 'prompt' ? (text ?? dialog.defaultValue()) : undefined;
    (accept ? dialog.accept(typed) : dialog.dismiss()).catch(() => undefined);
  }
}
`;
