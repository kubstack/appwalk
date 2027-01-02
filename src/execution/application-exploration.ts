import { runAgentLoop, type LoopResult, type LoopStep } from '../agent/loop.js';
import type { AgentLoopOptions } from '../agent/loop-options.js';
import type { EvidenceEntry, EvidenceLog } from '../evidence/log.js';
import type { EvidenceRecorder } from '../evidence/recorder.js';
import type { LlmProvider } from '../providers/provider.js';
import type { ReplayableStep } from '../verify/replay.js';
import { closeBrowserWithTimeout, createFlowStarter } from './browser-lifecycle.js';
import { endsSession } from './replay-execution.js';
import { toPersistedEntry } from './persisted-entry.js';
import type { PreparedApplication, RunSession } from './run-session.js';

/**
 * The two records of a run's steps. What is written down (evidence, manifest, generated tests) is `entries`, with
 * credentials turned into references and secrets blanked. What actually ran is `rawSteps`, held in memory only, and is
 * what replay reproduces: a step with its secrets taken out can describe what it did but no longer do it.
 */
export class RunRecord {
  readonly entries: EvidenceEntry[] = [];
  readonly rawSteps: Array<ReplayableStep & { flowIndex: number }> = [];
  private lastStepAt = Date.now();

  constructor(
    private readonly session: RunSession,
    readonly evidenceLog: EvidenceLog,
  ) {}

  /** The form in which a step is written down. */
  readonly persist = (entry: EvidenceEntry): EvidenceEntry => {
    const { secrets, redactor } = this.session;
    return toPersistedEntry(entry, redactor, secrets);
  };

  add(step: LoopStep, index: number, flowIndex: number, recorder: EvidenceRecorder): void {
    const { network, console: consoleEntries, runtimeErrors, webSocketFrames } = recorder.drain();
    const entry = this.persist({
      index,
      flowIndex,
      runId: this.session.runId,
      timestamp: new Date().toISOString(),
      ...step,
      network,
      console: consoleEntries,
      runtimeErrors,
      webSocketFrames,
    });
    const expectation = step.result?.expectation;
    const now = Date.now();
    this.rawSteps.push({
      flowIndex,
      toolCall: step.toolCall,
      error: step.error,
      elapsedMs: now - this.lastStepAt,
      result: expectation && { expectation: { status: expectation.status, detail: expectation.detail } },
    });
    this.lastStepAt = now;
    this.entries.push(entry);
    this.evidenceLog.append(entry);
  }

  ofLastFlow(): ReturnType<RunRecord['ofFlow']> {
    return this.ofFlow(this.rawSteps.at(-1)?.flowIndex ?? 0);
  }

  /** The steps of one flow, in both records, entry by entry. */
  ofFlow(flowIndex: number): { entries: EvidenceEntry[]; steps: ReplayableStep[] } {
    return {
      entries: this.entries.filter((entry) => entry.flowIndex === flowIndex),
      steps: this.rawSteps.filter((step) => step.flowIndex === flowIndex),
    };
  }
}

/** Lets the agent explore the prepared application, records every step, and closes the browser it used. */
export async function exploreApplication(
  session: RunSession,
  { page, recorder, baselineStorageState }: PreparedApplication,
  provider: LlmProvider,
  record: RunRecord,
  { signal, contextCheckpointActions }: Pick<AgentLoopOptions, 'signal' | 'contextCheckpointActions'>,
): Promise<LoopResult> {
  const { args, logger, lifecycle, trace } = session;
  logger.phase('Exploring application');
  const flowStarter = createFlowStarter({
    lifecycle,
    baseline: baselineStorageState,
    restoreData: session.restoresData ? () => session.restoreData() : undefined,
    // A flow that signed out ended the session on the server too, and the ones after it would start signed out. So can
    // restoring the data.
    renewBaseline: async (browser) =>
      session.restoresData || endsSession(record.ofLastFlow().entries) ? session.signInAgain(browser) : undefined,
    openFlowStart: (browser, address, fromBaseline) => session.openFlowStart(browser, address, fromBaseline),
    logger,
  });
  const discovery = await runAgentLoop(page, provider, {
    maxSteps: args.maxSteps,
    recorder,
    captureScreenshots: args.screenshots,
    persona: session.persona,
    scope: args.scope,
    expectations: args.expectations,
    logger,
    getBlockedRequests: () => session.blockedRequests('exploration'),
    getLeftOutSites: () => session.leftOutSites(),
    tabRegistryHandle: session.tabRegistryHandle,
    redactor: session.redactor,
    safety: session.guardOptions,
    uploadInputs: session.uploadInputs,
    signal,
    contextCheckpointActions,
    startFlowPage: flowStarter,
    restoresData: session.restoresData,
    onBrowserLost: (flowIndex) => session.browserLosses.push({ phase: 'exploration', flowIndex: flowIndex + 1 }),
    browserRestartHooks: trace,
    browserLifecycle: lifecycle,
    // The lifecycle adapter prepares every new context/page before its first navigation. This
    // callback remains the single active-page handoff for the loop, including same-context tabs.
    onActivePageChange: async (newPage) => {
      await lifecycle.prepareContext(newPage.context());
      await lifecycle.preparePage(newPage);
    },
    onStep: (step, index, flowIndex) => {
      session.noteSignIn(flowIndex);
      record.add(step, index, flowIndex, recorder);
    },
  });
  logger.debug('exploration.finalization_started', 'Finalizing exploration evidence and browser session');
  await recorder.waitForPendingBodies();
  await trace?.finish();
  await closeBrowserWithTimeout(discovery.finalPage.context().browser(), logger, 'exploration');
  logger.debug('exploration.finalization_completed', 'Exploration cleanup completed');
  session.warnOfBlockedRequests('exploration');
  const flowsFound = discovery.flows.length;
  if (discovery.error) {
    // The flows found before the failure are still verified and turned into tests.
    logger.error(`Exploration stopped early by an error after ${flowsFound} flow(s): ${discovery.error}`);
  } else {
    const budget = discovery.exhausted ? '; action budget reached' : '';
    logger.info(`Exploration completed: ${flowsFound} flow(s) found${budget}`);
  }
  logger.debug('exploration.completed', 'Exploration completed', {
    flowsFound,
    exhausted: discovery.exhausted,
    stopReason: discovery.stopReason,
  });
  return discovery;
}
