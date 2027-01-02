import {
  chromium,
  devices,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type BrowserType,
  type LaunchOptions,
  type Page,
} from 'playwright';
import type { BrowserEngine } from '../config.js';
import type { Persona } from '../agent/personas.js';
import { configurePageTimeouts, type BrowserLifecycle } from '../browser/actions.js';
import { watchBrowserMessages } from '../browser/browser-message.js';
import { watchDialogs } from '../browser/dialog.js';
import { watchFileWindows } from '../browser/file-window.js';
import { explainMissingBrowser } from '../browser/missing-browser.js';
import { openStartPage } from '../browser/open-page.js';
import { logError, type Logger } from '../logging/logger.js';
import { guardNewContext, type SafetyRequestOptions } from '../safety/guard.js';

const BROWSER_CLOSE_TIMEOUT_MS = 5_000;

export async function closeBrowserWithTimeout(
  browser: Browser | null | undefined,
  logger: Logger,
  phase: string,
): Promise<void> {
  if (!browser || !browser.isConnected()) return;

  logger.debug('browser.close_started', `Closing browser after ${phase}`, { phase });
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const closePromise = browser.close().then(
    () => true,
    (error: unknown) => {
      logger.debug('browser.close_failed', 'Browser close returned an error', { phase, error: logError(error) });
      return true;
    },
  );
  const closed = await Promise.race([
    closePromise,
    new Promise<boolean>((resolve) => {
      timeoutId = setTimeout(() => resolve(false), BROWSER_CLOSE_TIMEOUT_MS);
    }),
  ]);
  if (timeoutId !== undefined) clearTimeout(timeoutId);
  if (!closed) {
    logger.warn(`Browser cleanup exceeded ${BROWSER_CLOSE_TIMEOUT_MS}ms; continuing finalization`);
    logger.debug('browser.close_timeout', 'Browser close did not finish before the cleanup deadline', {
      phase,
      timeoutMs: BROWSER_CLOSE_TIMEOUT_MS,
    });
  } else {
    logger.debug('browser.close_completed', 'Browser cleanup completed', { phase });
  }
}

export async function closeContextWithTimeout(context: BrowserContext, logger: Logger, phase: string): Promise<void> {
  logger.debug('browser.context_close_started', `Closing browser context after ${phase}`, { phase });
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const closePromise = context.close().then(
    () => true,
    (error: unknown) => {
      logger.debug('browser.context_close_failed', 'Browser context close returned an error', {
        phase,
        error: logError(error),
      });
      return true;
    },
  );
  const closed = await Promise.race([
    closePromise,
    new Promise<boolean>((resolve) => {
      timeoutId = setTimeout(() => resolve(false), BROWSER_CLOSE_TIMEOUT_MS);
    }),
  ]);
  if (timeoutId !== undefined) clearTimeout(timeoutId);
  if (!closed) {
    logger.warn(`Browser context cleanup exceeded ${BROWSER_CLOSE_TIMEOUT_MS}ms; continuing finalization`);
    logger.debug('browser.context_close_timeout', 'Browser context close did not finish before the cleanup deadline', {
      phase,
      timeoutMs: BROWSER_CLOSE_TIMEOUT_MS,
    });
  } else {
    logger.debug('browser.context_close_completed', 'Browser context cleanup completed', { phase });
  }
}

export async function closeTrackedContexts(
  contexts: Set<BrowserContext>,
  logger: Logger,
  phase: string,
): Promise<void> {
  const ownedContexts = [...contexts];
  contexts.clear();
  for (const context of ownedContexts) {
    await closeContextWithTimeout(context, logger, phase);
  }
}

/** The browser to go on with: the same one, or a new one when that is gone. */
export async function runningBrowser(browser: Browser, lifecycle: BrowserLifecycle): Promise<Browser> {
  return browser.isConnected() ? browser : lifecycle.launchBrowser();
}

/** Browser storage as `context.storageState({ indexedDB: true })` returns it. */
export type FlowBaselineState = Awaited<ReturnType<BrowserContext['storageState']>>;

export interface FlowStarterOptions {
  lifecycle: BrowserLifecycle;
  /** The browser's storage right after the run's setup (login or a supplied session) — nothing a flow added. */
  baseline: FlowBaselineState;
  /** Puts the data of the application back. No page of the previous flow is open by then, so none can save over it. */
  restoreData?: () => Promise<void>;
  /** A new baseline when the flow that just ended made the last one useless, or nothing to keep it. */
  renewBaseline?: (browser: Browser) => Promise<FlowBaselineState | undefined>;
  /** Decides how the page is opened, where the baseline may not be enough. */
  openFlowStart?: (browser: Browser, address: string, fromBaseline: () => Promise<Page>) => Promise<Page>;
  logger: Logger;
}

/**
 * Returns the function that opens the page each flow after the first starts on. It is a fresh context seeded
 * only from the baseline, so a flow never inherits what an earlier one left behind: storage, extra tabs,
 * armed network handlers, a changed viewport or offline mode. The previous context (with all its tabs) is closed
 * once the new one is ready, so a trace segment is saved before its context goes away. When the browser itself is gone,
 * also while the page opens, the flow starts in a new one.
 */
export function createFlowStarter(options: FlowStarterOptions): (previousPage: Page, address: string) => Promise<Page> {
  const { lifecycle, renewBaseline, restoreData, logger } = options;
  const { openFlowStart = (_browser, _address, fromBaseline) => fromBaseline() } = options;
  let { baseline } = options;
  const openFromBaseline = async (browser: Browser, address: string): Promise<Page> => {
    const context = await lifecycle.createContext(browser, baseline);
    try {
      await lifecycle.prepareContext(context);
      const page = await lifecycle.createPage(context);
      await lifecycle.preparePage(page);
      await openStartPage(page, address);
      return page;
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
  };
  const openIn = async (browser: Browser, address: string): Promise<Page> => {
    baseline = (await renewBaseline?.(browser)) ?? baseline;
    return openFlowStart(browser, address, () => openFromBaseline(browser, address));
  };
  return async (previousPage, address) => {
    const previousContext = previousPage.context();
    const browser = previousContext.browser();
    if (!browser) throw new Error('Cannot start the next flow: the previous page has no browser.');
    if (restoreData) {
      // Only the pages: the trace of their context is saved when the next one is ready.
      await Promise.all(previousContext.pages().map((page) => page.close().catch(() => undefined)));
      await restoreData();
    }
    const running = await runningBrowser(browser, lifecycle);
    const page = await openIn(running, address).catch(async (error: unknown) => {
      if (running.isConnected()) throw error;
      return openIn(await lifecycle.launchBrowser(), address);
    });
    await closeContextWithTimeout(previousContext, logger, 'starting the next flow');
    return page;
  };
}

/** Maps the configured engine name to the Playwright BrowserType that launches it. */
export function resolveBrowserType(engine: BrowserEngine): BrowserType {
  switch (engine) {
    case 'firefox':
      return firefox;
    case 'webkit':
      return webkit;
    default:
      return chromium;
  }
}

/** The BrowserContext options a persona explores with: its time zone and its device. */
export function personaContextOptions(persona?: Persona): BrowserContextOptions {
  return {
    ...deviceContextOptions(persona),
    ...(persona?.timezone ? { timezoneId: persona.timezone } : {}),
  };
}

/** Converts a persona's device preset into BrowserContext options without letting the descriptor
 * silently override the engine selected by the run. */
function deviceContextOptions(persona?: Persona): BrowserContextOptions {
  if (!persona?.devicePreset) return {};
  const device = devices[persona.devicePreset];
  if (!device) throw new Error(`Unknown device preset "${persona.devicePreset}" for persona "${persona.name}".`);
  const { defaultBrowserType: _defaultBrowserType, ...contextOptions } = device;
  return contextOptions;
}

/**
 * The environment a browser starts with. On Linux without a UTF-8 locale, as in many containers, a browser cannot open a
 * file whose name has letters outside ASCII: an upload of it chooses nothing and reports no error.
 */
export function browserEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  if (platform !== 'linux' || /utf-?8/i.test(locale)) return env;
  return { ...env, LC_ALL: 'C.UTF-8' };
}

/**
 * Every browser a run launches, so the run can close all of them when it ends. A browser started by
 * `reopenBrowser` is handed to the caller only inside the new page, and a step that fails afterwards loses that
 * reference; the record here does not depend on it.
 */
export class BrowserTracker {
  private readonly launched = new Set<Browser>();

  /** `launchOptions` say how to start a browser where the way Playwright does it by itself does not work. */
  constructor(private readonly launchOptions: LaunchOptions = {}) {}

  async launch(browserType: BrowserType): Promise<Browser> {
    // Playwright's own handlers would close the browser and end the process the moment a signal arrives (exit code
    // 130 for SIGINT, 0 for SIGTERM), before the run could stop its work, write its report and exit with a code of
    // its own. The signals are handled by `withProcessCancellation`, which closes the browsers itself.
    const env = browserEnvironment(this.launchOptions.env);
    const options = { ...this.launchOptions, env, handleSIGINT: false, handleSIGTERM: false };
    const browser = await browserType.launch(options).catch((error: unknown) => {
      throw explainMissingBrowser(error, browserType.name() as BrowserEngine);
    });
    return this.track(browser);
  }

  track(browser: Browser): Browser {
    this.launched.add(browser);
    browser.once('disconnected', () => this.launched.delete(browser));
    return browser;
  }

  /** Closes every launched browser that is still running. Safe to call more than once. */
  async closeAll(logger: Logger): Promise<void> {
    await Promise.all([...this.launched].map((browser) => closeBrowserWithTimeout(browser, logger, 'run cleanup')));
  }
}

export interface BrowserLifecycleOptions {
  browserEngine: BrowserEngine;
  /** Records each launch; the run closes whatever is still running when it ends. */
  browsers: BrowserTracker;
  storageStatePath?: string;
  persona?: Persona;
  /** Every context keeps to the part of it that has to hold from the first page (`guardNewContext`); the rest of it is installed by `prepareContext`. */
  safety?: SafetyRequestOptions;
  prepareContext?: (context: BrowserContext) => Promise<void>;
  preparePage?: (page: Page) => Promise<void>;
}

/**
 * Creates the one lifecycle adapter used by the run's initial, same-context, cloned-context, and
 * restarted-browser paths. The storage snapshot is the only intentionally changing input; all
 * configured context settings and runtime preparation stay centralized here.
 */
export function createBrowserLifecycle(options: BrowserLifecycleOptions): BrowserLifecycle {
  const browserType = resolveBrowserType(options.browserEngine);
  const contextOptions = {
    ...personaContextOptions(options.persona),
    // An automated Chromium refuses to copy, which a user's browser allows on a click: every copy button would seem
    // broken. The other engines need no permission and do not know this one.
    ...(options.browserEngine === 'chromium' ? { permissions: ['clipboard-write'] } : {}),
  };
  return {
    launchBrowser: () => options.browsers.launch(browserType),
    createContext: async (browser, storageState) => {
      const context = await browser.newContext({
        ...contextOptions,
        ...(storageState
          ? { storageState }
          : options.storageStatePath
            ? { storageState: options.storageStatePath }
            : {}),
      });
      await watchBrowserMessages(context);
      watchDialogs(context);
      watchFileWindows(context);
      if (options.safety) await guardNewContext(context, options.safety);
      return context;
    },
    createPage: async (context) => {
      const page = await context.newPage();
      configurePageTimeouts(page);
      return page;
    },
    prepareContext: options.prepareContext ?? (async () => undefined),
    preparePage: options.preparePage ?? (async () => undefined),
  };
}
