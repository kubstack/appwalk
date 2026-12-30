import type { BrowserContext, Frame } from 'playwright';

/** Opens the line of an observation that repeats the browser's own message. The agent reads it, and so does the
 * verification of a flow. */
const MESSAGE_LINE = /^Browser message: /;

declare global {
  interface Window {
    /** The field the browser refused last, with the event that announced it, which the page may have cancelled. The
     * event itself forgets a field that is inside a web component. */
    __appwalkRefused?: { field: EventTarget | null; event: Event };
  }
}

/**
 * Lets the pages of a context remember which field the browser refused. When a form is sent with a wrong value, the
 * browser stops it and shows its own message in a bubble that is no part of the page, so the page reads as if nothing
 * had happened.
 *
 * The browser announces a refused field with an `invalid` event. A page that only asks whether a value is valid, as
 * many do while the user types, causes the same event, so one that follows typing is left out.
 */
export async function watchBrowserMessages(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    // An object rather than functions: the TypeScript loader wraps a named function in a helper the page does not have.
    const watcher = {
      typing: false,
      handleEvent(event: Event) {
        if (event.type === 'invalid') {
          // Every wrong field of the form is announced, and the browser's message is at the first.
          if (!this.typing) window.__appwalkRefused ??= { field: event.target, event };
          return;
        }
        window.__appwalkRefused = undefined;
        this.typing = event.type === 'input';
        // The event does not leave a web component, so it is listened for inside the ones that are used.
        for (const target of event.composedPath()) {
          if (target instanceof ShadowRoot) target.addEventListener('invalid', this, true);
        }
      },
    };
    for (const type of ['invalid', 'click', 'keydown', 'input']) window.addEventListener(type, watcher, true);
  });
}

/**
 * The browser's message at the field it refused, or nothing. The browser moves the focus to that field, and leaves it
 * alone when the page cancels the event to show a message of its own.
 */
export function readBrowserMessage(document: Frame): Promise<string | undefined> {
  return document.evaluate(() => {
    const refused = window.__appwalkRefused;
    const field = refused?.field as HTMLInputElement | null | undefined;
    if (!field?.validationMessage || refused!.event.defaultPrevented) return undefined;
    if ((field.getRootNode() as Document | ShadowRoot).activeElement !== field) return undefined;
    const label = field.getAttribute('aria-label') ?? field.labels?.[0]?.textContent ?? field.placeholder ?? '';
    const name = label.trim().replace(/\s+/g, ' ').slice(0, 80);
    const message = field.validationMessage.replace(/\s+/g, ' ');
    return `${JSON.stringify(message)} at ${name ? `the field ${JSON.stringify(name)}` : 'a field without a name'}`;
  });
}

export function formatBrowserMessage(message: string | undefined): string {
  return message ? `\n\nBrowser message: ${message}${NOT_SENT}` : '';
}

const NOT_SENT = '. The form was not sent.';
const IN_FRAME = ' in ';

/** The message of a document in a frame, with the path to that frame. */
export function browserMessageInFrame(message: string, path: string): string {
  return `${message}${IN_FRAME}${path}`;
}

/** The path to the frame whose form the browser refused, or nothing for a form of the page itself. */
export function frameOfBrowserMessage(snapshot: string): string | undefined {
  const line = snapshot.split('\n').find((candidate) => MESSAGE_LINE.test(candidate));
  // The name of the field is written in quotes and before the path.
  return line && /(?:"|a field without a name) in (frame=.+)\. The form was not sent\.$/.exec(line)?.[1];
}

/** Whether an observation was taken while the browser was refusing a form. */
export function showsBrowserMessage(snapshot: string): boolean {
  return snapshot.split('\n').some((line) => MESSAGE_LINE.test(line));
}
