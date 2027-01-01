import { framesOfLocator } from '../locator-syntax.js';
import { stat } from 'node:fs/promises';
import type { Browser, BrowserContext, BrowserContextOptions, Download, Page } from 'playwright';
import { describeFileContent, readFileContent, type DownloadedFile, type FileContent } from './downloaded-file.js';
import { toStepResult } from './snapshot.js';
import { resolveLocator } from './locator.js';
import type { StepResult } from '../types.js';
import { assertValidBurstCount } from '../limits.js';
import { assertValidWebUrl } from '../url.js';
import type { UploadInputPolicy } from '../security/upload-inputs.js';
import { watchDialogs } from './dialog.js';
import { watchFileWindows } from './file-window.js';
import { clearUnusedRouteHandlers } from './network-simulation.js';
import { waitForContent } from './page-faults.js';
import { trackInFlight } from './in-flight.js';
import { arrive } from './open-page.js';
import { reactsLate, type StepName } from '../agent/steps.js';
import { FILL_SETTLE_MS, QUIET_MS, SETTLE_MS, settle } from './settle.js';
import { SCROLL_ONE_SCREEN_SOURCE } from './page-scroll.js';
import { describeFocus, focusedElement, hasKeyboardFocus, rememberKey } from './keyboard-focus.js';

export * from './network-simulation.js';

export const ACTION_TIMEOUT_MS = 5000;
export const NAVIGATION_TIMEOUT_MS = 20000;
/** How long a clicked download control may take to start the download. Longer than a normal action: exports are
 * often generated on the server first. A click that fails does not wait for it. */
const DOWNLOAD_START_TIMEOUT_MS = 20000;
/** How long a started download may take to finish before it is cancelled and reported as failed. Playwright
 * exposes no progress, so time is the only bound there is on a stream that never ends. */
const DOWNLOAD_COMPLETE_TIMEOUT_MS = 60000;

export type ClickButton = 'left' | 'right' | 'middle';
export type ClickModifier = 'Alt' | 'Control' | 'Meta' | 'Shift';
type ClickOptions = { button?: ClickButton; modifiers?: ClickModifier[] };

/** Hooks for run-level services that must follow a browser replacement, such as tracing. */
export interface BrowserRestartHooks {
  beforeRestart?: (page: Page) => Promise<void>;
  afterRestart?: (page: Page) => Promise<void>;
}

/**
 * The single lifecycle boundary for browser replacement and page creation. Context/page setup is
 * deliberately injected by the run owner: actions must not guess which guards, recorders, traces,
 * fixtures, or persona settings a particular run needs.
 */
export interface BrowserLifecycle {
  launchBrowser(): Promise<Browser>;
  createContext(browser: Browser, storageState?: BrowserContextOptions['storageState']): Promise<BrowserContext>;
  createPage(context: BrowserContext): Promise<Page>;
  prepareContext(context: BrowserContext): Promise<void>;
  preparePage(page: Page): Promise<void>;
}

/** Applies Appwalk's timeout contract to every page, including pages from a new context. */
export function configurePageTimeouts(page: Page): void {
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
}

function viewportDimension(value: unknown, name: string): number {
  const dimension = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(dimension) || dimension <= 0) {
    throw new Error(`Viewport ${name} must be a positive integer.`);
  }
  return dimension;
}

/** Lists each IndexedDB database's object stores and record counts — not full row contents, which
 * could be arbitrarily large or contain values that don't serialize cleanly back across `page.evaluate`.
 * Store names + counts are already enough to tell whether an interruption dropped or duplicated data. */
async function summarizeIndexedDb(page: Page): Promise<string> {
  const summary = await page.evaluate(async () => {
    if (!('databases' in indexedDB)) return null;
    const dbInfos = await indexedDB.databases();
    const parts: string[] = [];
    for (const info of dbInfos) {
      if (!info.name) continue;
      // A database that another connection is holding back (a pending upgrade that is blocked) never answers an
      // open; waiting would stop the whole action. It is reported as unavailable and the rest is listed.
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const req = indexedDB.open(info.name!);
        const giveUp = setTimeout(() => resolve(null), 1500);
        req.onsuccess = () => {
          clearTimeout(giveUp);
          resolve(req.result);
        };
        req.onerror = () => {
          clearTimeout(giveUp);
          resolve(null);
        };
        req.onupgradeneeded = () => req.transaction?.abort();
        req.onblocked = () => {
          clearTimeout(giveUp);
          resolve(null);
        };
      });
      if (!db) {
        parts.push(`${info.name} (unavailable: it is busy or cannot be opened)`);
        continue;
      }
      const storeNames = Array.from(db.objectStoreNames);
      if (storeNames.length === 0) {
        parts.push(`${info.name} (no stores)`);
      } else {
        const tx = db.transaction(storeNames, 'readonly');
        const counts = await Promise.all(
          storeNames.map(
            (storeName) =>
              new Promise<string>((resolve) => {
                const req = tx.objectStore(storeName).count();
                req.onsuccess = () => resolve(`${storeName}=${req.result}`);
                req.onerror = () => resolve(`${storeName}=?`);
              }),
          ),
        );
        parts.push(`${info.name} [${counts.join(', ')}]`);
      }
      db.close();
    }
    return parts;
  });
  if (summary === null) return '(not supported on this page)';
  return summary.length ? summary.join('; ') : '(none)';
}

/** Storage isn't visible in the accessibility tree — appended to disruption actions' results as the
 * only way to observe what survived. Some origins throw on access; degrade to "(unavailable)" per
 * piece rather than failing the whole action. */
async function captureStorageSummary(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  const cookieList = cookies.length ? cookies.map((c) => c.name).join(', ') : '(none)';

  let localList: string;
  let sessionList: string;
  try {
    const [localKeys, sessionKeys] = await page.evaluate(() => [
      Object.keys(localStorage),
      Object.keys(sessionStorage),
    ]);
    localList = localKeys.length ? localKeys.join(', ') : '(none)';
    sessionList = sessionKeys.length ? sessionKeys.join(', ') : '(none)';
  } catch {
    localList = '(unavailable on this page)';
    sessionList = '(unavailable on this page)';
  }

  let idbSummary: string;
  try {
    idbSummary = await summarizeIndexedDb(page);
  } catch {
    idbSummary = '(unavailable on this page)';
  }

  return `Storage — cookies: ${cookieList}; localStorage keys: ${localList}; sessionStorage keys: ${sessionList}; indexedDB: ${idbSummary}`;
}

async function stepResultWithStorage(page: Page): Promise<StepResult> {
  return withStorage(page, await toStepResult(page));
}

async function withStorage(page: Page, result: StepResult): Promise<StepResult> {
  const storage = await captureStorageSummary(page);
  return { ...result, snapshot: `${result.snapshot}\n\n${storage}` };
}

export async function navigate(page: Page, url: string): Promise<StepResult> {
  assertValidWebUrl(url, 'navigate URL');
  const open = async () => {
    await arrive(page, (options) => page.goto(url, options)).catch(explainDownload);
    await waitForContent(page);
  };
  return actAndRead(page, 'navigate', open);

  function explainDownload(err: Error): never {
    // A response the browser saves as a file never becomes a page, so the page stays where it was.
    if (!/^page\.goto: Download is starting/.test(err.message)) throw err;
    throw new Error(
      `navigate: ${url} starts a file download instead of opening a page, so the page did not change. To check the file, use the download action on the link or button that starts it.`,
      { cause: err },
    );
  }
}

export function isPointerInterceptionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /intercepts pointer events|receives pointer events|would receive (?:the )?(?:click|pointer events)/i.test(
    message,
  );
}

/** Carries out an action and reads the page once it has what it asked for. */
async function actAndRead(page: Page, step: StepName, act: () => Promise<unknown>): Promise<StepResult> {
  const unanswered = await settle(page, act, reactsLate(step) ? FILL_SETTLE_MS : SETTLE_MS);
  const result = await toStepResult(page);
  if (unanswered.length === 0) return result;
  const note = `Still loading: no answer yet from ${unanswered.join(', ')}, so the page may still change. Use waitFor on what should come before you judge it.`;
  return { ...result, snapshot: `${result.snapshot}\n\n${note}` };
}

export async function click(
  page: Page,
  locator: string,
  button?: ClickButton,
  modifiers?: ClickModifier[],
): Promise<StepResult> {
  return actAndRead(page, 'click', () => clickThrough(page, locator, { button, modifiers }));
}

async function clickThrough(page: Page, locator: string, options?: ClickOptions): Promise<void> {
  try {
    await resolveLocator(page, locator).click(options);
  } catch (err) {
    // A modal/overlay from a previous action can intercept pointer events on the next
    // click. Escape closes most modal libraries — retry once before giving up.
    if (!isPointerInterceptionError(err)) throw err;
    await page.keyboard.press('Escape');
    await resolveLocator(page, locator).click(options);
  }
}

export async function doubleClick(
  page: Page,
  locator: string,
  button?: ClickButton,
  modifiers?: ClickModifier[],
): Promise<StepResult> {
  return actAndRead(page, 'doubleClick', () => resolveLocator(page, locator).dblclick({ button, modifiers }));
}

export async function fill(page: Page, locator: string, value: string): Promise<StepResult> {
  return actAndRead(page, 'fill', () => resolveLocator(page, locator).fill(value));
}

export async function select(page: Page, locator: string, value: string | string[]): Promise<StepResult> {
  return actAndRead(page, 'select', () => resolveLocator(page, locator).selectOption(value));
}

/** How long an application may take to move the focus to where the next key is meant to go. */
const FOCUS_MOVE_MS = 1000;

/** A key meant for whatever has the focus has nowhere to go when nothing has it, which waiting longer does not change. */
async function requireFocus(page: Page, locator: string, key: string): Promise<void> {
  const target = resolveLocator(page, locator);
  await target.waitFor({ state: 'attached', timeout: FOCUS_MOVE_MS }).catch(() => undefined);
  if ((await target.count()) > 0 || (await hasKeyboardFocus(page))) return;
  throw new Error(
    `pressKey: the focus is on no element, so nothing on the page can receive ${key}. A key on \`body\` goes to the page, where Tab starts again from the top.`,
  );
}

/**
 * Presses a key on an element. Playwright focuses the element first, but an element a keyboard cannot focus (a `div`
 * with a click handler, a link without `href`) ignores that, and the key goes to whatever had focus. The result says
 * so: it is what a keyboard-only user meets on such a control, on any site. A hidden element is no such control: nobody
 * can use it at all.
 */
export async function pressKey(page: Page, locator: string, key: string): Promise<StepResult> {
  if (locator.includes(':focus')) await requireFocus(page, locator, key);
  const target = resolveLocator(page, locator);
  const focusable = await target.evaluate((element) => {
    (element as HTMLElement).focus();
    // A key pressed on the page itself goes to the page, as it does before anything is focused.
    return (
      element === document.body || element === document.documentElement || element.matches(':focus, :focus-within')
    );
  });
  const shown = focusable || (await target.isVisible());
  const before = await focusedElement(page);
  const result = await actAndRead(page, 'pressKey', () => target.press(key));
  rememberKey(page, { key, frames: framesOfLocator(locator), focused: before });
  if (focusable) {
    const focus = await describeFocus(page, before);
    return focus ? { ...result, snapshot: `${result.snapshot}\n\nKeyboard: ${focus}` } : result;
  }
  const reason = shown
    ? `${locator} cannot take keyboard focus, so ${key} did not reach it. A keyboard-only user cannot operate it.`
    : `${locator} is hidden, so ${key} did not reach it. Use an element that the page shows.`;
  return { ...result, snapshot: `${result.snapshot}\n\nKeyboard: ${reason}` };
}

export async function check(page: Page, locator: string): Promise<StepResult> {
  return actAndRead(page, 'check', () => resolveLocator(page, locator).check());
}

export async function uncheck(page: Page, locator: string): Promise<StepResult> {
  return actAndRead(page, 'uncheck', () => resolveLocator(page, locator).uncheck());
}

export async function hover(page: Page, locator: string): Promise<StepResult> {
  return actAndRead(page, 'hover', () => resolveLocator(page, locator).hover());
}

export async function dragAndDrop(page: Page, source: string, target: string): Promise<StepResult> {
  return actAndRead(page, 'dragAndDrop', () => resolveLocator(page, source).dragTo(resolveLocator(page, target)));
}

export async function goBack(page: Page): Promise<StepResult> {
  return withStorage(page, await actAndRead(page, 'goBack', () => arrive(page, (options) => page.goBack(options))));
}

export async function goForward(page: Page): Promise<StepResult> {
  return withStorage(
    page,
    await actAndRead(page, 'goForward', () => arrive(page, (options) => page.goForward(options))),
  );
}

export async function reload(page: Page): Promise<StepResult> {
  return withStorage(page, await actAndRead(page, 'reload', () => arrive(page, (options) => page.reload(options))));
}

/** Removes one cookie, or all cookies when no name is supplied, so the next request can exercise
 * the application's handling of a missing or stale session credential. */
export async function clearCookie(page: Page, name?: string): Promise<StepResult> {
  if (name) {
    await page.context().clearCookies({ name });
  } else {
    await page.context().clearCookies();
  }
  return stepResultWithStorage(page);
}

/** Removes one key from the page's localStorage and sessionStorage, or everything in both, where many applications keep
 * the login instead of a cookie. */
export async function clearStorage(page: Page, name?: string): Promise<StepResult> {
  await page.evaluate((key) => {
    for (const storage of [localStorage, sessionStorage]) {
      if (key === undefined) storage.clear();
      else storage.removeItem(key);
    }
  }, name);
  return stepResultWithStorage(page);
}

/** Opens the current page's URL in a fresh context seeded from the same storageState — the closest
 * simulation of "restart the browser" / "open a bookmark fresh" this codebase can produce for a tab
 * that's meant to be abandoned. Used only by `openInNewTab`, which intentionally wants an independent
 * context (a real page reload from a cold context, not a live-shared one). */
async function cloneIntoNewTab(page: Page, lifecycle: BrowserLifecycle): Promise<Page> {
  const url = page.url();
  // `indexedDB: true` is required or the snapshot omits it, unlike a real new tab.
  const storageState = await page.context().storageState({ indexedDB: true });
  const browser = page.context().browser();
  if (!browser) throw new Error('cloneIntoNewTab: page has no browser (persistent context?)');
  const newContext = await lifecycle.createContext(browser, storageState);
  try {
    await lifecycle.prepareContext(newContext);
    const newPage = await lifecycle.createPage(newContext);
    await lifecycle.preparePage(newPage);
    await arrive(newPage, (options) => newPage.goto(url, options));
    return newPage;
  } catch (error) {
    await newContext.close().catch(() => undefined);
    throw error;
  }
}

/** Opens the current URL in a new tab and switches the active page to it. The old tab is left open —
 * matches a real user, and the caller closes the whole browser at the end of a run regardless. */
export async function openInNewTab(
  page: Page,
  lifecycle: BrowserLifecycle,
): Promise<StepResult & { activePage: Page }> {
  const newPage = await cloneIntoNewTab(page, lifecycle);
  const result = await stepResultWithStorage(newPage);
  return { ...result, activePage: newPage };
}

/** Opens the current URL in a genuine second page of the *same* browser context — real, live-shared
 * cookies/localStorage/sessionStorage, exactly like two tabs of one real browser profile. Requires the
 * caller's page to already live in an explicit context (`browser.newContext()`, not the `browser.newPage()`
 * shorthand, which Playwright reserves a single page for). The tools layer registers the result under a
 * stable id so `switchTab` can return to it later. */
export async function openTab(page: Page, lifecycle: BrowserLifecycle): Promise<StepResult & { activePage: Page }> {
  const url = page.url();
  const newPage = await lifecycle.createPage(page.context());
  await lifecycle.preparePage(newPage);
  await arrive(newPage, (options) => newPage.goto(url, options));
  const result = await stepResultWithStorage(newPage);
  return { ...result, activePage: newPage };
}

/** Makes a previously opened tab (tracked by the tools layer) the active page again. */
export async function switchTab(target: Page): Promise<StepResult & { activePage: Page }> {
  const result = await stepResultWithStorage(target);
  return { ...result, activePage: target };
}

/** Simulates fully closing and reopening the browser: saves the current context's storageState (this
 * captures cookies + localStorage, but NOT sessionStorage — Playwright's storageState API doesn't
 * carry it, which matches how a real browser restart also drops sessionStorage), closes the browser,
 * launches a fresh one from that saved state, and navigates back to the same URL. */
export async function reopenBrowser(
  page: Page,
  lifecycle: BrowserLifecycle,
  hooks?: BrowserRestartHooks,
): Promise<StepResult & { activePage: Page }> {
  const url = page.url();
  // Without `indexedDB: true`, Playwright's storageState snapshot omits IndexedDB entirely — that
  // would make this simulation lose IndexedDB data a real browser restart/new-tab actually keeps.
  const storageState = await page.context().storageState({ indexedDB: true });
  const browser = page.context().browser();
  if (!browser) throw new Error('reopenBrowser: page has no browser (persistent context?)');
  // Relaunches whichever engine was actually running (chromium/firefox/webkit), not hardcoded —
  // a run configured for firefox must reopen as firefox, not silently switch engines mid-flow.
  await hooks?.beforeRestart?.(page);
  await browser.close();
  const newBrowser = await lifecycle.launchBrowser();
  try {
    const newContext = await lifecycle.createContext(newBrowser, storageState);
    await lifecycle.prepareContext(newContext);
    const newPage = await lifecycle.createPage(newContext);
    await hooks?.afterRestart?.(newPage);
    await lifecycle.preparePage(newPage);
    await arrive(newPage, (options) => newPage.goto(url, options));
    const result = await stepResultWithStorage(newPage);
    return { ...result, activePage: newPage };
  } catch (error) {
    await newBrowser.close().catch(() => undefined);
    throw error;
  }
}

/** Scrolls a specific element into view, or one screen further down when no locator is given (infinite-scroll pages). */
export async function scroll(page: Page, locator?: string): Promise<StepResult> {
  return actAndRead(page, 'scroll', () =>
    locator ? resolveLocator(page, locator).scrollIntoViewIfNeeded() : page.evaluate(`(${SCROLL_ONE_SCREEN_SOURCE})()`),
  );
}

export async function setViewportSize(page: Page, width: unknown, height: unknown): Promise<StepResult> {
  const size = { width: viewportDimension(width, 'width'), height: viewportDimension(height, 'height') };
  return actAndRead(page, 'setViewportSize', () => page.setViewportSize(size));
}

/**
 * Uploads as a user does: through the control that opens the window for choosing a file. A file field named itself gets
 * the files straight, because an application often hides it behind such a control.
 */
export async function uploadFile(
  page: Page,
  locator: string,
  filePaths: readonly unknown[],
  inputPolicy: UploadInputPolicy,
): Promise<StepResult> {
  const approved = inputPolicy.resolve(filePaths);
  const files = approved.map((file) => file.absolutePath);
  const target = resolveLocator(page, locator);
  const isFileField = await target.evaluate((element) => element.matches('input[type="file"]'));
  if (isFileField) return actAndRead(page, 'uploadFile', () => target.setInputFiles(files));

  const result = await actAndRead(page, 'uploadFile', async () => {
    const fileWindow = await watchFileWindows(page.context()).openedBy(page, () => clickThrough(page, locator));
    if (!fileWindow) {
      throw new Error(
        `uploadFile: ${locator} was clicked and no window for choosing a file opened, so nothing was uploaded. The click may have changed the page.`,
      );
    }
    await fileWindow.setFiles(files);
  });
  return { ...result, throughFileWindow: true };
}

export interface DownloadOptions {
  /** Longest a click may take to start a download. */
  startTimeoutMs?: number;
  /** Longest a started download may take to finish before it is cancelled. */
  completeTimeoutMs?: number;
}

export interface DownloadResult extends StepResult {
  file: DownloadedFile;
}

function describeDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 1000)}s`;
}

/** Waits for a download to finish and returns its failure (null on success). A download still running at the
 * deadline is cancelled, so the browser stops receiving it, and reported as timed out. */
async function waitForDownload(
  file: Download,
  timeoutMs: number,
): Promise<{ failure: string | null } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
  });
  try {
    const outcome = await Promise.race([file.failure().then((failure) => ({ failure })), deadline]);
    if ('timedOut' in outcome) await file.cancel().catch(() => undefined);
    return outcome;
  } finally {
    clearTimeout(timer);
  }
}

/** Size and content of the file Playwright saved for a finished download; undefined when it cannot be read. */
async function readSavedFile(file: Download): Promise<{ size: number; content: FileContent } | undefined> {
  try {
    const savedPath = await file.path();
    return { size: (await stat(savedPath)).size, content: await readFileContent(savedPath) };
  } catch {
    return undefined;
  }
}

/** Clicks a download control and waits until Playwright has received the file — then actually
 * checks it, instead of only confirming the download event fired. A control that shows a spinner,
 * a fake success toast, or silently produces an empty file all look identical to "the event fired"
 * alone; reading the real saved file's size (and Playwright's own failure reason, if any) is the
 * difference between "a download started" and "a download actually happened". The generated test
 * performs the same event handshake without committing an environment-specific filesystem path. */
export async function download(page: Page, locator: string, options: DownloadOptions = {}): Promise<DownloadResult> {
  const startTimeoutMs = options.startTimeoutMs ?? DOWNLOAD_START_TIMEOUT_MS;
  const completeTimeoutMs = options.completeTimeoutMs ?? DOWNLOAD_COMPLETE_TIMEOUT_MS;
  // The wait has to start before the click, or a download that begins immediately is missed. Started apart
  // from the click, though, nothing handles it if the click throws: it times out later with no one awaiting
  // it, and Node ends the whole process on that unhandled rejection. Together, the first failure rejects
  // here and the other side is already handled.
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: startTimeoutMs }),
    resolveLocator(page, locator).click(),
  ]);
  const result = await toStepResult(page);

  const outcome = await waitForDownload(file, completeTimeoutMs);
  const filename = file.suggestedFilename();
  // A download that did not finish, or finished empty, is a failed action: counted as a success it would let a
  // flow that never produced a file pass as the one that exports it, and the generated test (which asserts a
  // non-empty file) would fail on a flow the exploration had called verified.
  if ('timedOut' in outcome) {
    throw new Error(
      `Download - ${filename} FAILED: did not finish within ${describeDuration(completeTimeoutMs)} and was cancelled`,
    );
  }
  if (outcome.failure) throw new Error(`Download - ${filename} FAILED: ${outcome.failure}`);

  const saved = await readSavedFile(file);
  if (saved?.size === 0)
    throw new Error(`Download - ${filename} is empty (0 bytes): the control produced a file with no content`);
  const note = saved
    ? `(${saved.size} bytes). ${describeFileContent(saved.content)}`
    : '(could not verify the saved file)';
  return {
    ...result,
    snapshot: `${result.snapshot}\n\nDownload - ${filename} ${note}`,
    ...(saved ? { download: { bytes: saved.size } } : {}),
    file: { name: filename, content: saved?.content },
  };
}

/** Cleans every one-shot handler left by an earlier tool action. */
export async function clearUnusedTransientHandlers(page: Page): Promise<{ dialog: boolean; routes: number }> {
  return {
    dialog: watchDialogs(page.context()).discardAnswer(),
    routes: await clearUnusedRouteHandlers(page),
  };
}

export async function waitFor(page: Page, locator: string): Promise<StepResult> {
  // Waiting means that any matching signal is enough. Using the first match avoids
  // failing on useful broad locators such as /Order confirmed|Thank you|success/.
  await resolveLocator(page, locator).first().waitFor({ state: 'visible' });
  return toStepResult(page);
}

const BURSTABLE_ACTIONS = new Set(['click', 'pressKey', 'check', 'uncheck']);
// Short on purpose: by the time burst is called, the target was already visible in the page snapshot
// the model just saw, so a repetition should resolve near-instantly. The real reason to keep this
// short is the common, *expected* case where an early repetition navigates away or removes the
// element — waiting the default 5s per repetition to discover that wastes real time for no benefit.
const BURST_REPEAT_TIMEOUT_MS = 1000;
/** How long a burst waits for the answers to what it sent. The request set is read right after, so a server
 * slower than the click settle would otherwise have its duplicates counted in the next step instead. */
const BURST_RESPONSE_TIMEOUT_MS = 5000;

/** What Playwright's failure to act on the target means, in words: Playwright's own message is a timeout with a call
 * log, which says nothing about whether the target left, was disabled, or was covered. */
function explainBurstStop(message: string): string {
  if (/intercepts pointer events/i.test(message)) return 'another element covered the target';
  if (/not enabled|disabled/i.test(message)) return 'the target became disabled';
  if (/not visible|hidden/i.test(message)) return 'the target became hidden';
  if (/waiting for locator|no element|detached|not attached/i.test(message)) {
    return 'the target is gone from the page, most likely because an earlier repetition navigated away or removed it';
  }
  return message.split('\n')[0] ?? message;
}

/** Fires one action `count` times back-to-back with no settle wait between repetitions — closer to a
 * real impatient double-click than N separate turns could simulate. Only actions where repeating makes
 * sense (`fill`/navigation don't).
 *
 * A repetition that can't find its target usually means an earlier one already navigated away or
 * removed the element — that's the useful signal, so it's reported, not thrown as an exception. */
export async function burst(
  page: Page,
  action: string,
  locator: string,
  count: number,
  key?: string,
): Promise<StepResult> {
  if (!BURSTABLE_ACTIONS.has(action)) {
    throw new Error(
      `burst: "${action}" can't be repeated this way — only ${[...BURSTABLE_ACTIONS].join(', ')} are supported.`,
    );
  }
  assertValidBurstCount(count);
  const target = resolveLocator(page, locator);
  const inFlight = trackInFlight(page.context());
  let completed = 0;
  let stoppedReason: string | null = null;
  let unanswered: number;
  try {
    for (let i = 0; i < count; i++) {
      try {
        switch (action) {
          case 'click':
            await target.click({ timeout: BURST_REPEAT_TIMEOUT_MS });
            break;
          case 'pressKey':
            await target.press(key ?? 'Enter', { timeout: BURST_REPEAT_TIMEOUT_MS });
            break;
          case 'check':
            await target.check({ timeout: BURST_REPEAT_TIMEOUT_MS });
            break;
          case 'uncheck':
            await target.uncheck({ timeout: BURST_REPEAT_TIMEOUT_MS });
            break;
        }
        completed++;
      } catch (err) {
        stoppedReason = explainBurstStop((err as Error).message);
        break;
      }
    }
    // Stopping part-way is the expected shape of a burst on a control that navigates or removes itself. Not even
    // one repetition is different: nothing was done, and a result that looks normal would count as the action.
    if (completed === 0) {
      throw new Error(`burst: no repetition could be performed: ${stoppedReason}.`);
    }
    await page.waitForTimeout(SETTLE_MS);
    unanswered = (await inFlight.waitForIdle(BURST_RESPONSE_TIMEOUT_MS, QUIET_MS)).length;
  } finally {
    inFlight.dispose();
  }
  const result = await toStepResult(page);
  const summary =
    stoppedReason === null
      ? `Burst: completed all ${completed}/${count} repetitions.`
      : `Burst: completed ${completed}/${count} repetitions, then stopped: ${stoppedReason}.`;
  const unansweredNote =
    unanswered > 0
      ? `\n${unanswered} request${unanswered === 1 ? '' : 's'} sent by the burst had not been answered after ${BURST_RESPONSE_TIMEOUT_MS / 1000}s, so the network evidence of this burst is incomplete.`
      : '';
  return { ...result, snapshot: `${result.snapshot}\n\n${summary}${unansweredNote}` };
}
