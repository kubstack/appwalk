import type { BrowserContext, Dialog } from 'playwright';
import type { BrowserDialog } from '../types.js';

/** How to answer a dialog. `text` is for one that asks for a text; without it, what the page filled in is kept. */
export interface DialogAnswer {
  accept: boolean;
  text?: string;
}

/** What the browser asks before a page with unsaved changes is left. It does not hand the words over, so these are the
 * ones Chrome shows. */
export const LEAVE_PAGE_QUESTION = 'Leave site? Changes you made may not be saved.';

/** A dialog of a flow, and whether its answer was prepared for it. */
interface ShownDialog {
  dialog: BrowserDialog;
  prepared: boolean;
}

/** The dialogs of a flow, the oldest first, and how many of them the agent was told about. */
interface DialogLog {
  shown: ShownDialog[];
  told: number;
}

/**
 * Answers the dialogs the browser itself opens for the pages of a context (alert, confirm, prompt, and the question
 * before a page with unsaved changes is left) and keeps what they said. They are no part of the page, and it stands
 * still until they are answered, so nothing read from the page can tell that there was one.
 *
 * A prepared answer holds for every dialog of the next action. Any other dialog that offers a choice is cancelled, which
 * commits to nothing. Only the question before leaving is accepted, because the action has asked to leave.
 */
export class DialogWatch {
  private log: DialogLog = { shown: [], told: 0 };
  private prepared: { answer: DialogAnswer; used: boolean } | undefined;

  constructor(context: BrowserContext) {
    context.on('dialog', (dialog) => this.answer(dialog));
  }

  prepare(answer: DialogAnswer): void {
    this.prepared = { answer, used: false };
  }

  /** Ends the prepared answer. Says whether there was one that no dialog needed. */
  discardAnswer(): boolean {
    const unused = this.prepared?.used === false;
    this.prepared = undefined;
    return unused;
  }

  /** The dialogs since the last time this was asked. */
  takeNew(): ShownDialog[] {
    const { shown, told } = this.log;
    this.log.told = shown.length;
    return shown.slice(told);
  }

  /** What every dialog of the flow said, one on a line. */
  said(): string {
    return this.log.shown.map(({ dialog }) => dialog.message).join('\n');
  }

  /** For a flow that goes on in another context: from now on both share what the flow has seen. */
  continueFrom(earlier: DialogWatch): void {
    if (this.log === earlier.log) return;
    earlier.log.shown.push(...this.log.shown);
    this.log = earlier.log;
  }

  private answer(dialog: Dialog): void {
    const type = dialog.type() as BrowserDialog['type'];
    const { accept, text } = this.prepared?.answer ?? { accept: type === 'alert' || type === 'beforeunload' };
    if (this.prepared) this.prepared.used = true;
    const typed = accept && type === 'prompt' ? (text ?? dialog.defaultValue()) : undefined;
    const message = type === 'beforeunload' ? LEAVE_PAGE_QUESTION : dialog.message().replace(/\s+/g, ' ').trim();
    this.log.shown.push({
      dialog: { type, message, accepted: accept, ...(typed === undefined ? {} : { text: typed }) },
      prepared: this.prepared !== undefined,
    });
    // The page can be gone before the answer arrives, and then nothing waits for it.
    (accept ? dialog.accept(typed) : dialog.dismiss()).catch(() => undefined);
  }
}

const watches = new WeakMap<BrowserContext, DialogWatch>();

/** The watch of a context, which starts the first time it is asked for. */
export function watchDialogs(context: BrowserContext): DialogWatch {
  const watch = watches.get(context) ?? new DialogWatch(context);
  watches.set(context, watch);
  return watch;
}

const MAX_TOLD = 10;
const MAX_TOLD_CHARS = 500;

/** The dialogs of an action as the agent reads them, each a note of its own. */
export function describeDialogs(dialogs: readonly ShownDialog[]): string[] {
  const notes = dialogs.slice(0, MAX_TOLD).map((shown) => `Browser dialog: ${describeDialog(shown)}`);
  const more = dialogs.length - notes.length;
  return more > 0 ? [...notes, `Browser dialog: ${more} more followed.`] : notes;
}

function describeDialog({ dialog: { type, message, accepted, text }, prepared }: ShownDialog): string {
  const said = JSON.stringify(message.slice(0, MAX_TOLD_CHARS));
  const otherwise = (how: string): string =>
    prepared ? '' : ` This was not your choice: ${how}, call handleDialog right before the same action.`;
  switch (type) {
    case 'alert':
      return `the page said ${said}.`;
    case 'confirm':
      return `the page asked ${said} and got the answer ${accepted ? 'OK' : 'Cancel'}.${otherwise('to answer OK')}`;
    case 'prompt':
      return `the page asked for a text with ${said} and ${accepted ? `got ${JSON.stringify(text)}` : 'was cancelled'}.${otherwise('to type one')}`;
    case 'beforeunload':
      return `the browser asked ${said} and the answer was to ${accepted ? 'leave' : 'stay'}.${otherwise('to stay')}`;
  }
}
