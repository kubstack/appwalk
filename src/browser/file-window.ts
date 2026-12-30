import { errors, type BrowserContext, type FileChooser, type Page } from 'playwright';

/**
 * Answers the windows for choosing a file that the pages of a context open. Such a window belongs to the computer of the
 * user, not to the page, so nothing read from the page can tell that there was one.
 *
 * One that an upload waits for gets its files. Any other is closed without a file, which commits to nothing, and is
 * counted, so that a control that opens it does not seem to do nothing.
 */
export class FileWindowWatch {
  private closed = 0;
  private isAwaited = false;

  constructor(context: BrowserContext) {
    for (const page of context.pages()) this.watch(page);
    context.on('page', (page) => this.watch(page));
  }

  /** Whether a window was closed without a file since the last time this was asked. */
  takeClosed(): boolean {
    const hasClosed = this.closed > 0;
    this.closed = 0;
    return hasClosed;
  }

  /** The window that `open` opens, for the caller to choose files in. Undefined when none opens in time. */
  async openedBy(page: Page, open: () => Promise<unknown>): Promise<FileChooser | undefined> {
    this.isAwaited = true;
    try {
      // Together, so that an `open` that fails leaves no wait behind that nobody handles.
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser').catch((error: unknown) => {
          if (error instanceof errors.TimeoutError) return undefined;
          throw error;
        }),
        open(),
      ]);
      return chooser;
    } finally {
      this.isAwaited = false;
    }
  }

  private watch(page: Page): void {
    page.on('filechooser', (chooser) => {
      if (this.isAwaited) return;
      this.closed += 1;
      // Watching keeps the browser from opening the window, so the page is told what closing it would tell. The page can
      // be gone by then, and then nothing waits for it.
      chooser
        .element()
        .dispatchEvent('cancel')
        .catch(() => undefined);
    });
  }
}

const watches = new WeakMap<BrowserContext, FileWindowWatch>();

/** The watch of a context, which starts the first time it is asked for. */
export function watchFileWindows(context: BrowserContext): FileWindowWatch {
  const watch = watches.get(context) ?? new FileWindowWatch(context);
  watches.set(context, watch);
  return watch;
}

/** What the agent reads after an action that opened a window nobody chose a file in. */
export const FILE_WINDOW_NOTE =
  'File window: a window for choosing a file opened and was closed without one. To choose a file in it, call uploadFile with the control that opens it.';
