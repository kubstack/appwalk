import { join } from 'node:path';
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
import { installDestructiveActionGuard, type BlockedRequest, type SafetyRequestOptions } from '../safety/guard.js';
import { replay, type ReplayAction, type ReplayResult } from '../verify/replay.js';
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

export interface ReplayExecutionInput {
  replayBrowser: Browser;
  flow: FlowResult;
  flowIndex: number;
  runId: string;
  actions: ReplayAction[];
  expectedExpectations: ExpectationObservation[];
  args: RunOptions;
  persona?: Persona;
  redactor: Redactor;
  flowLogger: Logger;
  guardOptions: SafetyRequestOptions;
  uploadInputs: UploadInputPolicy;
  createdNumbers: CreatedNumberReader;
  /** Browser storage right after the run's setup; every flow after the first starts from it. */
  baselineStorageState: FlowBaselineState;
  /** Set when the baseline signs nobody in, as a flow ended its session (see `endsSession`) or the application keeps
   * the login only in the open page: the replay then signs in itself. */
  signInAgain?: boolean;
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

/** What a replay needs to start where its flow did, whether it repeats the flow or a scenario derived from it. */
type ReplayStart = Pick<
  ReplayExecutionInput,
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
export async function guardReplayStart(
  context: BrowserContext,
  start: ReplayStart,
  options: SafetyRequestOptions,
): Promise<void> {
  if (repeatsSetup(start) && signsInWithPassword(start.args)) return;
  await installDestructiveActionGuard(context, options);
}

export function replayStorage(start: ReplayStart): FlowBaselineState | string | undefined {
  return repeatsSetup(start) ? start.args.storageStatePath : start.baselineStorageState;
}

export async function openReplayStart(page: Page, start: ReplayStart): Promise<void> {
  const { args, flow, flowIndex, flowLogger, navigateOrLogin } = start;
  const { startAddress } = flow;
  if (!repeatsSetup(start)) return navigateOrLogin(page, args, true, startAddress, flowLogger);
  await navigateOrLogin(page, args, false, args.url, flowLogger, startAddress);
  if (flowIndex > 0 && page.url() !== startAddress) await openStartPage(page, startAddress);
}

/** Owns the browser mechanics of one clean replay. Reporting and response variants consume its
 * result, but do not need to know how contexts, pages, listeners, or trace cleanup are managed. */
export async function executeReplay(input: ReplayExecutionInput): Promise<ReplayExecutionResult> {
  const {
    replayBrowser: initialBrowser,
    flow,
    flowIndex,
    runId,
    actions,
    args,
    persona,
    redactor,
    flowLogger,
    guardOptions,
    uploadInputs,
    getBlockedRequests,
    setActiveRecorder,
    trackedContexts,
    browsers,
  } = input;
  let replayRecorder: EvidenceRecorder | undefined;
  let runtimeServicesReady = false;
  let traceSession: TraceSession | undefined;
  const replayTabRegistryHandle: TabRegistryHandle = { tabs: new Map() };
  const browserLifecycle: BrowserLifecycle = createBrowserLifecycle({
    browsers,
    browserEngine: args.browserEngine,
    storageStatePath: args.storageStatePath,
    persona,
    safety: guardOptions,
    prepareContext: async (context) => {
      if (!runtimeServicesReady) return;
      await installDestructiveActionGuard(context, guardOptions);
    },
    preparePage: async (page) => {
      if (!runtimeServicesReady || !replayRecorder) return;
      replayRecorder.reattach(page);
      attachPopupDetection(page, flowLogger, replayTabRegistryHandle);
      attachCrashDetection(page, replayRecorder);
      attachWebSocketCapture(page, replayRecorder);
      await traceSession?.switchTo(page);
    },
  });
  const replayContext = await browserLifecycle.createContext(initialBrowser, replayStorage(input));
  trackedContexts.add(replayContext);
  await guardReplayStart(replayContext, input, guardOptions);
  const blockedBefore = getBlockedRequests?.().length ?? 0;
  const replayPage = await browserLifecycle.createPage(replayContext);

  let replayResult: ReplayResult | undefined;
  let replayBrowser = initialBrowser;
  try {
    try {
      await openReplayStart(replayPage, input);
    } catch (error) {
      throw new SessionStartError((error as Error).message, { cause: error });
    }
    replayRecorder = new EvidenceRecorder(replayContext, flowLogger, { redactor });
    setActiveRecorder(replayRecorder);
    if (args.trace) {
      traceSession = await createTraceSession(replayContext, joinTracePath(args, runId, flowIndex), flowLogger);
    }
    const openedInFull = (getBlockedRequests?.().length ?? 0) === blockedBefore;
    runtimeServicesReady = true;
    await browserLifecycle.prepareContext(replayContext);
    await browserLifecycle.preparePage(replayPage);
    replayResult = await replay(
      replayPage,
      actions,
      verificationModesFor(
        persona?.verificationMode ?? 'completion',
        flow.outcome,
        persona,
        actions.map((toolCall) => ({ toolCall })),
      ),
      replayRecorder,
      input.expectedExpectations,
      undefined,
      flowLogger,
      getBlockedRequests,
      undefined,
      async (newPage) => {
        trackedContexts.add(newPage.context());
        await browserLifecycle.prepareContext(newPage.context());
        await browserLifecycle.preparePage(newPage);
      },
      replayTabRegistryHandle,
      { safety: guardOptions, browserRestartHooks: traceSession, browserLifecycle, uploadInputs },
      input.createdNumbers,
    );
    // A page that could not ask for its content is empty because of Appwalk.
    if (!openedInFull) replayResult.pageFaults = replayResult.pageFaults.filter(({ fault }) => !isEmptyFault(fault));
    const activeBrowser = replayResult.finalPage.context().browser();
    if (activeBrowser && activeBrowser !== replayBrowser) replayBrowser = activeBrowser;
    return { replayBrowser, replayResult, replayRecorder };
  } finally {
    await traceSession?.finish();
    if (replayResult) {
      const finalContext = replayResult.finalPage.context();
      await replayResult.finalPage.close();
      trackedContexts.add(finalContext);
    }
    await closeTrackedContexts(trackedContexts, flowLogger, `flow ${flowIndex + 1}`);
  }
}

function joinTracePath(args: RunOptions, runId: string, flowIndex: number): string {
  return join(args.output, 'traces', `${runId}-flow-${flowIndex + 1}.zip`);
}
