import {
  chromium,
  devices,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserType,
  type Page,
} from 'playwright';
import type { BrowserEngine } from '../config.js';
import type { Persona } from '../agent/personas.js';
import { configurePageTimeouts, type BrowserLifecycle } from '../browser/actions.js';
import { logError, type Logger } from '../logging/logger.js';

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

/** Browser storage as `context.storageState({ indexedDB: true })` returns it. */
export type FlowBaselineState = Awaited<ReturnType<BrowserContext['storageState']>>;

export interface FlowStarterOptions {
  lifecycle: BrowserLifecycle;
  /** The browser's storage right after the run's setup (login or a supplied session) — nothing a flow added. */
  baseline: FlowBaselineState;
  logger: Logger;
}

/**
 * Returns the function that opens the page each flow after the first starts on. It is a fresh context seeded
 * only from the baseline, so a flow never inherits what an earlier one left behind: storage, extra tabs,
 * armed network handlers, a changed viewport or offline mode. The page is prepared but not yet navigated,
 * and the previous context (with all its tabs) is closed once the new one is ready, so a trace segment
 * is saved before its context goes away.
 */
export function createFlowStarter(options: FlowStarterOptions): (previousPage: Page) => Promise<Page> {
  const { lifecycle, baseline, logger } = options;
  return async (previousPage) => {
    const previousContext = previousPage.context();
    const browser = previousContext.browser();
    if (!browser) throw new Error('Cannot start the next flow: the previous page has no browser.');
    const context = await lifecycle.createContext(browser, baseline);
    try {
      await lifecycle.prepareContext(context);
      const page = await lifecycle.createPage(context);
      await lifecycle.preparePage(page);
      await closeContextWithTimeout(previousContext, logger, 'starting the next flow');
      return page;
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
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

/** Converts a persona's device preset into BrowserContext options without letting the descriptor
 * silently override the engine selected by the run. */
export function deviceContextOptions(persona?: Persona): Record<string, unknown> {
  if (!persona?.devicePreset) return {};
  const device = devices[persona.devicePreset];
  if (!device) throw new Error(`Unknown device preset "${persona.devicePreset}" for persona "${persona.name}".`);
  const { defaultBrowserType: _defaultBrowserType, ...contextOptions } = device;
  return contextOptions;
}

/** How the browsers of a run are started, where it differs from what Playwright does by itself. */
export interface BrowserSetup {
  proxyServer?: string;
  userAgentNote?: string;
  browserPath?: string;
  browserArgs?: string[];
}

/** Playwright takes the login of a proxy apart from its address. */
function proxySettings(address: string): { server: string; username?: string; password?: string } {
  const { protocol, host, username, password } = new URL(address);
  const login = username ? { username: decodeURIComponent(username), password: decodeURIComponent(password) } : {};
  return { server: `${protocol}//${host}`, ...login };
}

/**
 * Every browser a run launches, so the run can close all of them when it ends. A browser started by
 * `reopenBrowser` is handed to the caller only inside the new page, and a step that fails afterwards loses that
 * reference; the record here does not depend on it.
 */
export class BrowserTracker {
  private readonly launched = new Set<Browser>();

  /** With a proxy, every browser of the run reaches the network through it and in no other way. */
  constructor(private readonly setup: BrowserSetup = {}) {}

  async launch(browserType: BrowserType): Promise<Browser> {
    // Playwright's own handlers would close the browser and end the process the moment a signal arrives (exit code
    // 130 for SIGINT, 0 for SIGTERM), before the run could stop its work, write its report and exit with a code of
    // its own. The signals are handled by `withProcessCancellation`, which closes the browsers itself.
    return this.track(
      await browserType.launch({
        handleSIGINT: false,
        handleSIGTERM: false,
        ...(this.setup.proxyServer ? { proxy: proxySettings(this.setup.proxyServer) } : {}),
        ...(this.setup.browserPath ? { executablePath: this.setup.browserPath } : {}),
        ...(this.setup.browserArgs ? { args: this.setup.browserArgs } : {}),
      }),
    );
  }

  track(browser: Browser): Browser {
    this.launched.add(browser);
    browser.once('disconnected', () => this.launched.delete(browser));
    return browser;
  }

  /** The context option that adds the note to the user agent of a device, or to the browser's own. */
  async userAgentOption(browser: Browser, deviceUserAgent: unknown): Promise<{ userAgent?: string }> {
    if (!this.setup.userAgentNote) return {};
    const original = typeof deviceUserAgent === 'string' ? deviceUserAgent : await ownUserAgent(browser);
    return { userAgent: `${original} ${this.setup.userAgentNote}` };
  }

  /** Closes every launched browser that is still running. Safe to call more than once. */
  async closeAll(logger: Logger): Promise<void> {
    await Promise.all([...this.launched].map((browser) => closeBrowserWithTimeout(browser, logger, 'run cleanup')));
  }
}

async function ownUserAgent(browser: Browser): Promise<string> {
  const page = await browser.newPage();
  try {
    return await page.evaluate(() => navigator.userAgent);
  } finally {
    await page.close();
  }
}

export interface BrowserLifecycleOptions {
  browserEngine: BrowserEngine;
  /** Records each launch; the run closes whatever is still running when it ends. */
  browsers: BrowserTracker;
  storageStatePath?: string;
  persona?: Persona;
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
  const contextOptions = deviceContextOptions(options.persona);
  return {
    launchBrowser: () => options.browsers.launch(browserType),
    createContext: async (browser, storageState) =>
      browser.newContext({
        ...contextOptions,
        ...(await options.browsers.userAgentOption(browser, contextOptions.userAgent)),
        ...(storageState
          ? { storageState }
          : options.storageStatePath
            ? { storageState: options.storageStatePath }
            : {}),
      }),
    createPage: async (context) => {
      const page = await context.newPage();
      configurePageTimeouts(page);
      return page;
    },
    prepareContext: options.prepareContext ?? (async () => undefined),
    preparePage: options.preparePage ?? (async () => undefined),
  };
}
