import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import type { Browser, BrowserContext, LaunchOptions, Page } from 'playwright';
import type { ReportBrowserLoss } from '../report/contract.js';
import { PERSONAS, type Persona } from '../agent/personas.js';
import type { TabRegistryHandle } from '../agent/tools.js';
import { resolveAuthMethod } from '../auth-method.js';
import type { BrowserLifecycle } from '../browser/actions.js';
import { dismissKnownConsentBanner } from '../browser/consent.js';
import { login } from '../browser/login.js';
import { lostLogin, viewOf, type PageView } from '../browser/lost-login.js';
import { openStartPage } from '../browser/open-page.js';
import { EvidenceRecorder } from '../evidence/recorder.js';
import type { Logger } from '../logging/logger.js';
import { installDestructiveActionGuard, type BlockedRequest, type SafetyConfig } from '../safety/guard.js';
import { createOriginPolicy, isForeignSite } from '../safety/origin-policy.js';
import type { Redactor } from '../security/redaction.js';
import { storageStateSecrets } from '../security/storage-state-secrets.js';
import { createUploadInputPolicy, type UploadInputPolicy } from '../security/upload-inputs.js';
import { runSecrets, type RunSecrets } from './persisted-entry.js';
import { restoreData } from './restore-data.js';
import type { RunOptions } from './run-options.js';
import { BrowserTracker, createBrowserLifecycle, type FlowBaselineState } from './browser-lifecycle.js';
import {
  attachCrashDetection,
  attachPopupDetection,
  attachWebSocketCapture,
  createTraceSession,
  type TraceSession,
} from './browser-observability.js';
import { appLogger } from '../logging/logger-state.js';
import { blockedRequestsThatCount, leftOutSites } from './run-summaries.js';
import { signInName, type SafetyEvent } from './run-types.js';

async function openAsVisitor(page: Page, url: string): Promise<void> {
  await openStartPage(page, url);
  await dismissKnownConsentBanner(page);
}

/**
 * Opens the page a run or a flow starts on, signed in as the run is. `startedAt` is where the flow started that is
 * now repeated: a login that leads there has arrived, and one that only the open page keeps would not survive opening
 * another one.
 */
export async function navigateOrLogin(
  page: Page,
  args: RunOptions,
  hasPreloadedState = false,
  startUrl = args.url,
  logger = appLogger,
  startedAt?: string,
): Promise<void> {
  const method = hasPreloadedState
    ? 'storageState'
    : resolveAuthMethod({ storageState: args.storageStatePath, email: args.email, password: args.password });
  if (method === 'storageState') {
    logger.debug('browser.navigation_started', 'Navigating with preloaded storage state', { startUrl });
    await openAsVisitor(page, startUrl);
  } else if (method === 'credentials' && args.email && args.password) {
    logger.debug('browser.navigation_started', 'Navigating with credential login', { startUrl });
    const { email, password, loginUrl } = args;
    const policy = createOriginPolicy(args.url, args.allowOrigins, loginUrl);
    const signIn = () => login(page, loginUrl ?? startUrl, email, password, { logger, policy });
    await signIn();
    if (!loginUrl || [new URL(startUrl).href, startedAt].includes(page.url())) return;
    // The login page only signs in. The run starts at its own address, unless the login ends with leaving the page.
    const landing = { url: page.url(), view: await viewOf(page) };
    await openAsVisitor(page, startUrl);
    if (!(await viewOf(page)).asksToSignIn) return;
    // The start page may offer the login to everyone. The page that the login led to tells.
    await openStartPage(page, landing.url);
    if ((await viewOf(page)).asksToSignIn && !landing.view.asksToSignIn) {
      logger.info('The application keeps the login only in the open page, so the run starts where the login leads.');
      await signIn();
    } else await openAsVisitor(page, startUrl);
  } else {
    logger.debug('browser.navigation_started', 'Navigating as an anonymous session', { startUrl });
    await openAsVisitor(page, startUrl);
  }
}

/** The URL rules of the options and those of the file they name, taken together. */
export function loadSafetyConfig({ safetyRules, safetyConfigPath }: RunOptions): SafetyConfig | undefined {
  if (!safetyConfigPath) return safetyRules;
  const file = JSON.parse(readFileSync(safetyConfigPath, 'utf-8')) as SafetyConfig;
  if (!safetyRules) return file;
  return {
    allow: [...(file.allow ?? []), ...(safetyRules.allow ?? [])],
    block: [...(file.block ?? []), ...(safetyRules.block ?? [])],
    ignoreBlocked: [...(file.ignoreBlocked ?? []), ...(safetyRules.ignoreBlocked ?? [])],
  };
}

/** The signed-in application, ready to be explored. */
export interface PreparedApplication {
  page: Page;
  recorder: EvidenceRecorder;
  /** The browser as the run's setup left it (login or a supplied session). Every flow starts from this, in exploration
   * and in replay, so no flow inherits what an earlier one did. Held in memory only: it carries the live session. */
  baselineStorageState: FlowBaselineState;
}

/** What one persona's run uses from its first browser to its last: the browsers, the safety guard and its record of
 * blocked requests, the trace, and the recorder of whichever page is being driven. */
export class RunSession {
  readonly persona: Persona | undefined;
  readonly safetyEvents: SafetyEvent[] = [];
  readonly redirectEvents: SafetyEvent[] = [];
  /** Where the browser was gone and the run went on in a new one. */
  readonly browserLosses: ReportBrowserLoss[] = [];
  /** Kept pointed at whichever flow's tab registry is current inside runAgentLoop (rebuilt per flow), so a popup
   * discovered mid-exploration lands in the registry the agent's next switchTab call will actually read, not a stale
   * one from a flow that already ended. */
  readonly tabRegistryHandle: TabRegistryHandle = { tabs: new Map() };
  readonly guardOptions;
  readonly uploadInputs: UploadInputPolicy;
  /** Every browser this run launches, whichever lifecycle starts it, so the end of the run can close what is left. */
  readonly browsers: BrowserTracker;
  readonly lifecycle: BrowserLifecycle;
  /** Which part of the run a blocked request belongs to. */
  phase: SafetyEvent['phase'] = 'exploration';
  activeRecorder: EvidenceRecorder | undefined;
  trace: TraceSession | undefined;
  /** Set once a flow found that the stored browser state does not keep the login. Every flow and replay after that
   * signs in by itself. */
  signsInEveryFlow = false;
  /** The sign-in each flow started from (see `signInName`), by the position of the flow. */
  private readonly signInOfFlow = new Map<number, number>();
  /** How often this run has signed in with the password so far. */
  private signIns = 0;
  /** The page the first flow starts on, as long as nothing has told yet whether the login outlives it. */
  private firstStart: PageView | undefined;
  /** Off during the run's setup, which is not recorded, and guarded only when it does not sign in. */
  private servicesReady = false;

  constructor(
    readonly runId: string,
    readonly args: RunOptions,
    readonly redactor: Redactor,
    readonly logger: Logger,
    launchOptions?: LaunchOptions,
    readonly signal?: AbortSignal,
  ) {
    this.browsers = new BrowserTracker(launchOptions);
    // The name was checked against the known personas when the options were resolved (`applyConfig`).
    this.persona = args.personaName ? PERSONAS[args.personaName] : undefined;
    this.guardOptions = {
      originPolicy: createOriginPolicy(args.url, args.allowOrigins, args.loginUrl),
      loadPolicy: args.loadOnlyFrom && createOriginPolicy(args.url, [...args.allowOrigins, ...args.loadOnlyFrom]),
      allowDestructive: args.allowDestructive,
      config: loadSafetyConfig(args),
      logger,
      onBlocked: (request: BlockedRequest) => {
        this.safetyEvents.push({ phase: this.phase, ...request });
        this.activeRecorder?.markSafetyBlocked(request);
      },
      onRedirectedPastRule: (request: BlockedRequest) => {
        this.redirectEvents.push({ phase: this.phase, ...request });
      },
    };
    this.uploadInputs = createUploadInputPolicy(args.uploadsDir);
    this.lifecycle = createBrowserLifecycle({
      browsers: this.browsers,
      browserEngine: args.browserEngine,
      storageStatePath: args.storageStatePath,
      persona: this.persona,
      safety: this.guardOptions,
      prepareContext: (context) => this.prepareContext(context),
      preparePage: (page) => this.preparePage(page),
    });
  }

  /** Signs in to the application, then starts guarding and recording it. */
  async prepareApplication(browser: Browser): Promise<PreparedApplication> {
    const { args, logger, redactor, lifecycle } = this;
    // All contexts/pages in exploration are created through the lifecycle adapter. That keeps the
    // persona's context settings and page timeout contract identical across the initial page, tabs,
    // cloned contexts, and a browser restart.
    const context = await lifecycle.createContext(browser);
    const page = await lifecycle.createPage(context);
    attachPopupDetection(page, logger, this.tabRegistryHandle);
    // Only a sign-in has to send something before the rules apply.
    if (!this.signsInWithPassword) await installDestructiveActionGuard(context, this.guardOptions);
    await logger.task('Navigating to application URL', () => navigateOrLogin(page, args, false, args.url, logger));
    const baselineStorageState = await context.storageState({ indexedDB: true });
    if (this.signsInWithPassword) {
      this.signIns += 1;
      this.firstStart = await viewOf(page);
    }
    // The session is a secret from here on, whether a login created it or a storage state supplied it.
    redactor.learn(storageStateSecrets(baselineStorageState));
    // Start recording after setup so login and token-refresh traffic never become application
    // fixtures. Also context-scoped, for the same reason.
    const recorder = new EvidenceRecorder(context, logger, {
      redactor,
      isForeignSite: (url) => isForeignSite(this.guardOptions.originPolicy, url),
    });
    this.activeRecorder = recorder;
    if (args.trace) {
      this.trace = await createTraceSession(context, join(args.output, `trace-exploration-${this.runId}.zip`), logger);
    }
    this.servicesReady = true;
    await lifecycle.prepareContext(context);
    await lifecycle.preparePage(page);
    return { page, recorder, baselineStorageState };
  }

  /** Opens the page of a flow after the first: with the stored state of the browser, or signed in anew when that state
   * does not keep the login. */
  async openFlowStart(browser: Browser, address: string, fromBaseline: () => Promise<Page>): Promise<Page> {
    if (this.signsInEveryFlow) return (await this.openSignedIn(browser, address)) ?? fromBaseline();
    const page = await fromBaseline();
    const { firstStart } = this;
    this.firstStart = undefined;
    if (!firstStart || !(await lostLogin(firstStart, await viewOf(page), () => this.visitorView(browser, address)))) {
      return page;
    }
    this.logger.info('The application keeps the login only in the open page. Signing in again for every flow.');
    this.signsInEveryFlow = true;
    const signedIn = await this.openSignedIn(browser, address);
    if (!signedIn) return page;
    await page.context().close();
    // What the signed-out page did belongs to no flow.
    await this.activeRecorder?.waitForPendingBodies();
    this.activeRecorder?.drain();
    return signedIn;
  }

  /** Signs in in a browser context of its own, unguarded and unrecorded like the first time. */
  private async openSignedIn(browser: Browser, address: string): Promise<Page | undefined> {
    const { args, lifecycle, logger, redactor } = this;
    const context = await lifecycle.createContext(browser);
    const page = await lifecycle.createPage(context);
    try {
      await navigateOrLogin(page, args, false, args.url, logger, address);
      if (page.url() !== address) await openStartPage(page, address);
    } catch (error) {
      await context.close();
      logger.warn(`Could not sign in for the next flow: ${(error as Error).message}`);
      return undefined;
    }
    this.signIns += 1;
    redactor.learn(storageStateSecrets(await context.storageState({ indexedDB: true })));
    await lifecycle.prepareContext(context);
    await lifecycle.preparePage(page);
    return page;
  }

  private async visitorView(browser: Browser, address: string): Promise<PageView> {
    const context = await this.lifecycle.createContext(browser);
    await installDestructiveActionGuard(context, this.guardOptions);
    try {
      const page = await this.lifecycle.createPage(context);
      await openAsVisitor(page, address);
      return await viewOf(page);
    } finally {
      await context.close();
    }
  }

  private get signsInWithPassword(): boolean {
    const { storageStatePath: storageState, email, password } = this.args;
    return resolveAuthMethod({ storageState, email, password }) === 'credentials';
  }

  get restoresData(): boolean {
    return this.args.restoreData !== undefined;
  }

  /** Puts the data of the application back, when the user said how. Every flow and every replay starts with it. */
  async restoreData(logger: Logger = this.logger): Promise<void> {
    const { args, redactor, signal } = this;
    if (args.restoreData) await restoreData(args.restoreData, { logger, redactor, signal });
  }

  /** The browser's storage after a new sign-in, for the flows after one that may have ended the session; nothing without
   * a login form. */
  async signInAgain(browser: Browser): Promise<FlowBaselineState | undefined> {
    const { args, logger, redactor, lifecycle } = this;
    if (!this.signsInWithPassword || this.signsInEveryFlow) return undefined;
    const context = await lifecycle.createContext(browser);
    try {
      await navigateOrLogin(await lifecycle.createPage(context), args, false, args.url, logger);
      const state = await context.storageState({ indexedDB: true });
      this.signIns += 1;
      redactor.learn(storageStateSecrets(state));
      return state;
    } catch (error) {
      logger.warn(`Could not sign in again for the next flow: ${(error as Error).message}`);
      return undefined;
    } finally {
      await context.close();
    }
  }

  /** Notes that a flow goes on from the latest sign-in. */
  noteSignIn(flowIndex: number): void {
    this.signInOfFlow.set(flowIndex, this.signIns);
  }

  /** The sign-in a flow started from, if it started from one. */
  signInOf(flowIndex: number): string | undefined {
    const number = this.signInOfFlow.get(flowIndex);
    return number ? signInName(this.runId, number) : undefined;
  }

  /** What lets this run in, its login and the keys in the addresses, for what is written down (`toPersistedEntry`). */
  get secrets(): RunSecrets {
    return runSecrets(this.args);
  }

  blockedRequests(phase: SafetyEvent['phase']): SafetyEvent[] {
    return blockedRequestsThatCount(this.safetyEvents, phase, this.guardOptions.originPolicy.allowed);
  }

  /** What pages wanted to load from sites the user did not name, so far. */
  leftOutSites(): string[] {
    return leftOutSites(this.safetyEvents);
  }

  warnOfBlockedRequests(phase: SafetyEvent['phase']): void {
    const blocked = this.blockedRequests(phase).length;
    if (blocked === 0) return;
    this.logger.warn(`Safety policy blocked ${blocked} destructive request${blocked === 1 ? '' : 's'} during ${phase}`);
  }

  async close(): Promise<void> {
    // The normal path finishes the trace right after exploration. If something threw before that, the trace is saved
    // here, while its browser is still open; finishing twice does nothing the second time.
    await this.trace?.finish();
    await this.browsers.closeAll(this.logger);
  }

  private async prepareContext(context: BrowserContext): Promise<void> {
    if (!this.servicesReady) return;
    await installDestructiveActionGuard(context, this.guardOptions);
  }

  private async preparePage(page: Page): Promise<void> {
    if (!this.servicesReady) return;
    this.activeRecorder?.reattach(page);
    attachPopupDetection(page, this.logger, this.tabRegistryHandle);
    attachCrashDetection(page, this.activeRecorder!);
    attachWebSocketCapture(page, this.activeRecorder!);
    await this.trace?.switchTo(page);
  }
}
