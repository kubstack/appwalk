import type { Browser, BrowserContext, Page } from 'playwright';
import type { Persona } from '../agent/personas.js';
import { verificationModesFor } from '../agent/verification.js';
import type { TabRegistryHandle } from '../agent/tools.js';
import type { BrowserLifecycle } from '../browser/actions.js';
import { openStartPage } from '../browser/open-page.js';
import { isEmptyFault } from '../browser/page-faults.js';
import type { FlowResult } from '../agent/loop.js';
import type { RunOptions } from './run-options.js';
import { EvidenceRecorder } from '../evidence/recorder.js';
import type { ExpectationObservation } from '../types.js';
import type { UploadInputPolicy } from '../security/upload-inputs.js';
import { isForeignSite } from '../safety/origin-policy.js';
import { installDestructiveActionGuard, type BlockedRequest, type SafetyRequestOptions } from '../safety/guard.js';
import { replay, type ReplayAction, type ReplayResult, type ReplayScenario } from '../verify/replay.js';
import type { Logger } from '../logging/logger.js';
import { resolveAuthMethod } from '../auth-method.js';
import type { CreatedNumberReader } from '../verify/created-numbers.js';
import type { NamedStep } from '../verify/own-names.js';
import { Redactor } from '../security/redaction.js';
import {
  attachCrashDetection,
  attachPopupDetection,
  attachWebSocketCapture,
  createTraceSession,
  type TraceSession,
} from './browser-observability.js';
import {
  BrowserTracker,
  closeTrackedContexts,
  createBrowserLifecycle,
  type FlowBaselineState,
} from './browser-lifecycle.js';

/** What every replay in a run uses, whether it repeats a flow or a scenario derived from it. */
export interface ReplaySetup {
  replayBrowser: Browser;
  flow: Pick<FlowResult, 'startAddress' | 'outcome'>;
  flowIndex: number;
  args: RunOptions;
  persona?: Persona;
  redactor: Redactor;
  flowLogger: Logger;
  guardOptions: SafetyRequestOptions;
  uploadInputs: UploadInputPolicy;
  /** Browser storage right after the run's setup; every flow after the first starts from it. */
  baselineStorageState: FlowBaselineState;
  /** Set when the baseline may sign nobody in, as a flow ended its session (see `endsSession`), restoring the data could
   * have, or the application keeps the login only in the open page: the replay then signs in itself. */
  signInAgain?: boolean;
  /** Puts the data of the application back, before the browser opens it. */
  restoreData: () => Promise<void>;
  getBlockedRequests: () => readonly BlockedRequest[];
  navigateOrLogin: (
    page: Page,
    args: RunOptions,
    hasPreloadedState?: boolean,
    startUrl?: string,
    logger?: Logger,
    startedAt?: string,
  ) => Promise<void>;
  setActiveRecorder: (recorder: EvidenceRecorder) => void;
  trackedContexts: Set<BrowserContext>;
  /** The run's record of launched browsers, shared with every lifecycle the run creates. */
  browsers: BrowserTracker;
}

/** What one replay does: the steps, and all in which the replay of a flow and the one of a scenario differ. */
export interface ReplayPlan {
  actions: ReplayAction[];
  expectedExpectations: ExpectationObservation[];
  /** Names the replay in the log of the cleanup after it. */
  label: string;
  /** The logger of the steps, when they need a more precise one than the rest of the flow. */
  logger?: Logger;
  /** Where to save the trace, when there is to be one. */
  tracePath?: string;
  /** Gives the steps the numbers that the records of this replay get. A scenario has none: it answers with the responses
   * captured while exploring, which hold the numbers used then. */
  createdNumbers?: CreatedNumberReader;
  scenario?: ReplayScenario & {
    /** Makes the changed response ready on a page, before the page asks for anything. */
    preparePage: (page: Page) => Promise<void>;
  };
}

export interface ReplayExecutionResult {
  replayBrowser: Browser;
  replayResult: ReplayResult;
  replayRecorder: EvidenceRecorder;
}

/** The clean session could not be opened or signed in to, so nothing of the flow was repeated. */
export class SessionStartError extends Error {}

const SIGN_OUT_URL = /\/(?:log|sign)[-_]?(?:out|off)(?:[/?#.]|$)/i;

/**
 * Whether a flow signed out. The application then ends the session on the server too, so the storage every flow starts
 * from no longer signs anyone in, for the flows replayed after it and for those explored before it alike.
 */
export function endsSession(steps: readonly NamedStep[]): boolean {
  return steps.some(
    (step) =>
      !step.error &&
      (step.network ?? []).some(
        (entry) => SIGN_OUT_URL.test(entry.url) && entry.status !== undefined && entry.status < 400,
      ),
  );
}

/** What a replay needs to start where its flow did. */
type ReplayStart = Pick<
  ReplaySetup,
  'args' | 'flow' | 'flowIndex' | 'flowLogger' | 'baselineStorageState' | 'signInAgain' | 'navigateOrLogin'
>;

/** The first flow re-runs the real setup (login or supplied session), which proves a clean browser can get in at all.
 * Every later flow starts from that setup's baseline, as it did in exploration, unless the baseline signs nobody in. */
function repeatsSetup({ args, flowIndex, signInAgain }: ReplayStart): boolean {
  return flowIndex === 0 || (signInAgain === true && signsInWithPassword(args));
}

function signsInWithPassword({ storageStatePath: storageState, email, password }: RunOptions): boolean {
  return resolveAuthMethod({ storageState, email, password }) === 'credentials';
}

/** Puts a new context under the safety rules before its first page opens, unless it signs in there: that has to send
 * something, and the rules follow right after it. */
async function guardReplayStart(
  context: BrowserContext,
  start: ReplayStart,
  options: SafetyRequestOptions,
): Promise<void> {
  if (repeatsSetup(start) && signsInWithPassword(start.args)) return;
  await installDestructiveActionGuard(context, options);
}

function replayStorage(start: ReplayStart): FlowBaselineState | string | undefined {
  return repeatsSetup(start) ? start.args.storageStatePath : start.baselineStorageState;
}

async function openReplayStart(page: Page, start: ReplayStart): Promise<void> {
  const { args, flow, flowIndex, flowLogger, navigateOrLogin } = start;
  const { startAddress } = flow;
  if (!repeatsSetup(start)) return navigateOrLogin(page, args, true, startAddress, flowLogger);
  await navigateOrLogin(page, args, false, args.url, flowLogger, startAddress);
  if (flowIndex > 0 && page.url() !== startAddress) await openStartPage(page, startAddress);
}

/** Owns the browser mechanics of one clean replay, of a flow or of a scenario: its context, pages, listeners, trace and
 * their cleanup. What to make of the result is up to the caller. */
export async function executeReplay(setup: ReplaySetup, plan: ReplayPlan): Promise<ReplayExecutionResult> {
  const { args, flow, persona, redactor, flowLogger, guardOptions, uploadInputs, getBlockedRequests } = setup;
  const { trackedContexts, browsers } = setup;
  const { actions, expectedExpectations, tracePath, createdNumbers, scenario } = plan;
  await setup.restoreData();
  let recorder: EvidenceRecorder | undefined;
  let traceSession: TraceSession | undefined;
  /** Off until the start page is open: getting there is not part of the flow. */
  let servicesReady = false;
  const tabRegistryHandle: TabRegistryHandle = { tabs: new Map() };
  const browserLifecycle: BrowserLifecycle = createBrowserLifecycle({
    browsers,
    browserEngine: args.browserEngine,
    storageStatePath: args.storageStatePath,
    persona,
    safety: guardOptions,
    prepareContext: async (context) => {
      if (!servicesReady) return;
      await installDestructiveActionGuard(context, guardOptions);
    },
    preparePage: async (page) => {
      await scenario?.preparePage(page);
      if (!servicesReady || !recorder) return;
      recorder.reattach(page);
      attachPopupDetection(page, flowLogger, tabRegistryHandle);
      attachCrashDetection(page, recorder);
      attachWebSocketCapture(page, recorder);
      await traceSession?.switchTo(page);
    },
  });
  const context = await browserLifecycle.createContext(setup.replayBrowser, replayStorage(setup));
  trackedContexts.add(context);

  let replayResult: ReplayResult | undefined;
  try {
    await guardReplayStart(context, setup, guardOptions);
    const blockedBefore = getBlockedRequests().length;
    const page = await browserLifecycle.createPage(context);
    await browserLifecycle.preparePage(page);
    try {
      await openReplayStart(page, setup);
    } catch (error) {
      throw new SessionStartError((error as Error).message, { cause: error });
    }
    recorder = new EvidenceRecorder(context, flowLogger, {
      redactor,
      isForeignSite: (url) => isForeignSite(guardOptions.originPolicy, url),
    });
    setup.setActiveRecorder(recorder);
    if (tracePath) traceSession = await createTraceSession(context, tracePath, flowLogger);
    const openedInFull = getBlockedRequests().length === blockedBefore;
    servicesReady = true;
    await browserLifecycle.prepareContext(context);
    await browserLifecycle.preparePage(page);
    replayResult = await replay(page, actions, {
      mode: verificationModesFor(
        persona?.verificationMode ?? 'completion',
        flow.outcome,
        persona,
        actions.map((toolCall) => ({ toolCall })),
      ),
      recorder,
      expectedExpectations,
      scenario,
      logger: plan.logger ?? flowLogger,
      getBlockedRequests,
      onActivePageChange: async (newPage) => {
        trackedContexts.add(newPage.context());
        await browserLifecycle.prepareContext(newPage.context());
        await browserLifecycle.preparePage(newPage);
      },
      tabRegistryHandle,
      runtime: { safety: guardOptions, browserRestartHooks: traceSession, browserLifecycle, uploadInputs },
      createdNumbers,
    });
    // A page that could not ask for its content is empty because of Appwalk.
    if (!openedInFull) replayResult.pageFaults = replayResult.pageFaults.filter(({ fault }) => !isEmptyFault(fault));
    const replayBrowser = replayResult.finalPage.context().browser() ?? setup.replayBrowser;
    return { replayBrowser, replayResult, replayRecorder: recorder };
  } finally {
    await traceSession?.finish();
    if (replayResult) {
      const finalContext = replayResult.finalPage.context();
      await replayResult.finalPage.close();
      trackedContexts.add(finalContext);
    }
    await closeTrackedContexts(trackedContexts, flowLogger, plan.label);
  }
}
