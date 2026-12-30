import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import type { Browser, BrowserContext, LaunchOptions, Page } from 'playwright';
import { PERSONAS, type Persona } from '../agent/personas.js';
import type { TabRegistryHandle } from '../agent/tools.js';
import { resolveAuthMethod } from '../auth-method.js';
import type { BrowserLifecycle } from '../browser/actions.js';
import { dismissKnownConsentBanner } from '../browser/consent.js';
import { login } from '../browser/login.js';
import { openStartPage } from '../browser/open-page.js';
import { EvidenceRecorder } from '../evidence/recorder.js';
import type { Logger } from '../logging/logger.js';
import { installDestructiveActionGuard, type BlockedRequest, type SafetyConfig } from '../safety/guard.js';
import { createOriginPolicy } from '../safety/origin-policy.js';
import type { Redactor } from '../security/redaction.js';
import type { Credentials } from '../security/credential-references.js';
import { storageStateSecrets } from '../security/storage-state-secrets.js';
import { createUploadInputPolicy, type UploadInputPolicy } from '../security/upload-inputs.js';
import type { CliArgs } from './args.js';
import { BrowserTracker, createBrowserLifecycle, type FlowBaselineState } from './browser-lifecycle.js';
import {
  attachCrashDetection,
  attachPopupDetection,
  attachWebSocketCapture,
  createTraceSession,
  type TraceSession,
} from './browser-observability.js';
import { appLogger } from './logger-state.js';
import { blockedRequestsThatCount, leftOutSites } from './run-summaries.js';
import type { SafetyEvent } from './run-types.js';

export async function navigateOrLogin(
  page: Page,
  args: CliArgs,
  hasPreloadedState = false,
  startUrl = args.url,
  logger = appLogger,
) {
  const method = hasPreloadedState
    ? 'storageState'
    : resolveAuthMethod({ storageState: args.storageStatePath, email: args.email, password: args.password });
  if (method === 'storageState') {
    logger.debug('browser.navigation_started', 'Navigating with preloaded storage state', { startUrl });
    await openStartPage(page, startUrl);
    await dismissKnownConsentBanner(page);
  } else if (method === 'credentials' && args.email && args.password) {
    logger.debug('browser.navigation_started', 'Navigating with credential login', { startUrl });
    await login(page, args.loginUrl ?? startUrl, args.email, args.password, logger);
    if (args.loginUrl) {
      // The login page only signs in. The run starts at its own address.
      await openStartPage(page, startUrl);
      await dismissKnownConsentBanner(page);
    }
  } else {
    logger.debug('browser.navigation_started', 'Navigating as an anonymous session', { startUrl });
    await openStartPage(page, startUrl);
    await dismissKnownConsentBanner(page);
  }
}

/** The URL rules of the options and those of the file they name, taken together. */
function loadSafetyConfig({ safetyRules, safetyConfigPath }: CliArgs): SafetyConfig | undefined {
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
  /** Off during the run's setup, which is neither guarded nor recorded. */
  private servicesReady = false;

  constructor(
    readonly runId: string,
    readonly args: CliArgs,
    readonly redactor: Redactor,
    readonly logger: Logger,
    launchOptions?: LaunchOptions,
  ) {
    this.browsers = new BrowserTracker(launchOptions);
    // The name was checked against the known personas when the options were resolved (`applyConfig`).
    this.persona = args.personaName ? PERSONAS[args.personaName] : undefined;
    this.guardOptions = {
      originPolicy: createOriginPolicy(args.url, args.allowOrigins),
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
    await logger.task('Navigating to application URL', () => navigateOrLogin(page, args, false, args.url, logger));
    const baselineStorageState = await context.storageState({ indexedDB: true });
    // The session is a secret from here on, whether a login created it or a storage state supplied it.
    redactor.learn(storageStateSecrets(baselineStorageState));
    // Start recording after setup so login and token-refresh traffic never become application
    // fixtures. Also context-scoped, for the same reason.
    const recorder = new EvidenceRecorder(context, logger, { redactor });
    this.activeRecorder = recorder;
    if (args.trace) {
      this.trace = await createTraceSession(context, join(args.output, `trace-exploration-${this.runId}.zip`), logger);
    }
    this.servicesReady = true;
    await lifecycle.prepareContext(context);
    await lifecycle.preparePage(page);
    return { page, recorder, baselineStorageState };
  }

  /** The browser's storage after a new sign-in, for the flows after one that signed out; nothing without a login form. */
  async signInAgain(browser: Browser): Promise<FlowBaselineState | undefined> {
    const { args, logger, redactor, lifecycle } = this;
    const { storageStatePath: storageState, email, password } = args;
    if (resolveAuthMethod({ storageState, email, password }) !== 'credentials') return undefined;
    const context = await lifecycle.createContext(browser);
    try {
      await navigateOrLogin(await lifecycle.createPage(context), args, false, args.url, logger);
      const state = await context.storageState({ indexedDB: true });
      redactor.learn(storageStateSecrets(state));
      return state;
    } catch (error) {
      logger.warn(`Could not sign in again after a flow signed out: ${(error as Error).message}`);
      return undefined;
    } finally {
      await context.close();
    }
  }

  /** What the account of this run signs in with, for what is written down (`toPersistedEntry`). */
  get credentials(): Credentials {
    return { username: this.args.email, password: this.args.password };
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
