import type { Page } from 'playwright';
import { executeToolCall, verifyExpectation } from '../agent/tools.js';
import { onlyChecks } from '../agent/steps.js';
import type { TabRegistryHandle, ToolRuntime } from '../agent/tools.js';
import type { VerificationMode } from '../agent/verification.js';
import {
  FinalPageMarks,
  networkOfBursts,
  uncheckedRepeats,
  verifyFlow,
  type BurstRecord,
} from '../agent/verification.js';
import { ACTION_TIMEOUT_MS } from '../browser/actions.js';
import { showsBrokenPage } from '../browser/broken-page.js';
import { usedFramesOf, withOnlyFrames } from '../browser/frame-sections.js';
import { captureSnapshot, toStepResult } from '../browser/snapshot.js';
import { isEmptyFault, lastingEmptyFault } from '../browser/page-faults.js';
import { isApplicationError } from '../evidence/application-error.js';
import type { EvidenceRecorder } from '../evidence/recorder.js';
import type { ToolCall } from '../providers/provider.js';
import type { ResponseExpectation, ResponseFixtureSelector } from '../response/variants.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import type { Logger } from '../logging/logger.js';
import { flowOrigins, isFlowRequest } from '../agent/state-change.js';
import type { BlockedRequest } from '../safety/guard.js';
import type { CreatedNumberReader } from './created-numbers.js';
import { pageFaultSightings, type PageFaultSighting } from './page-fault-sightings.js';

export interface ReplayResult {
  reproduced: boolean;
  /** Whether the selected verification mode passed after all actions executed. */
  verificationPassed: boolean;
  /** The page the replay started on. */
  start: Pick<StepResult, 'url' | 'snapshot'>;
  finalUrl: string;
  steps: StepResult[];
  /** The step that failed, counted from 1 like the steps in the report. */
  failedAt?: { step: number; action: string; error: string };
  expectationsReproduced: boolean;
  /** Whether everything but `blockedRequests` speaks for a confirmation: the replay got where the recording did. */
  sameResult: boolean;
  /** The writes that a burst repeated here and no check looked into (see `uncheckedRepeats`). */
  uncheckedRepeats: string[];
  /** What the safety policy did not send during this replay. */
  blockedRequests: readonly BlockedRequest[];
  finalSnapshot: string;
  /** What is wrong with the pages this replay went through, whatever the flow was about. */
  pageFaults: PageFaultSighting[];
  /** The first successful observation of a derived scenario expectation, if one was supplied. */
  variantExpectationResult?: import('../agent/tools.js').ToolCallResult;
  variantExpectationStep?: number;
  /** Whether the response selected by the variant was actually applied during replay. */
  variantSourceMatched?: boolean;
  /** The page actually active when replay ended — the same page it was called with, unless an action
   * (a new tab, a reopened browser) switched it. The caller must close this page's browser. */
  finalPage: Page;
}

/**
 * A recorded step reduced to what replay needs. An evidence entry satisfies it, and so does the in-memory
 * step the orchestration keeps while exploring. Replay is fed the latter: evidence has had credentials and
 * other secrets taken out of its inputs, so it can describe what a step did but no longer reproduce it.
 */
export interface ReplayableStep {
  toolCall?: { name: string; input: Record<string, unknown> };
  error?: string;
  /** How long after the step before it this one was over. */
  elapsedMs?: number;
  result?: { expectation?: Pick<ExpectationObservation, 'status' | 'detail' | 'found' | 'numbersAtFirst'> };
}

/** A step to run again. */
export interface ReplayAction extends ToolCall {
  /** How long the application had for it when it was recorded: since the step before it that is run again, with the
   * agent's thinking and failed attempts in between. */
  recordedMs?: number;
}

/** The longest a replayed step waits for what it needs; what Playwright itself allows an action. */
const MAX_STEP_TIMEOUT_MS = 30_000;
/** The application does not take exactly as long every time. */
const STEP_TIME_RESERVE = 1.5;

/**
 * How long a replayed step waits for what it needs. An agent thinks between its steps, and the application goes on
 * loading meanwhile; a replay follows at once. So it gets as long as it had when the step worked, and some more.
 */
export function stepTimeoutMs({ recordedMs = 0 }: ReplayAction): number {
  return Math.min(Math.max(recordedMs * STEP_TIME_RESERVE, ACTION_TIMEOUT_MS), MAX_STEP_TIMEOUT_MS);
}

/** Whether replay runs a recorded step again: a browser action that worked, not a failed attempt. */
export function isRepeated({ toolCall, error }: Pick<ReplayableStep, 'toolCall' | 'error'>): boolean {
  return toolCall !== undefined && !error && toolCall.name !== 'flowComplete';
}

/** Pulls out just the successful tool calls from recorded steps — replay isn't interested in the agent's failed exploratory attempts, only the sequence that actually worked. `flowComplete` isn't a browser action, so it's excluded here too. */
export function extractActions(steps: readonly ReplayableStep[]): ReplayAction[] {
  const actions: ReplayAction[] = [];
  let recordedMs = 0;
  for (const step of steps) {
    const { toolCall, elapsedMs = 0 } = step;
    recordedMs += elapsedMs;
    if (!toolCall || !isRepeated(step)) continue;
    actions.push({ id: `replay-${actions.length}`, name: toolCall.name, input: toolCall.input, recordedMs });
    recordedMs = 0;
  }
  return actions;
}

/**
 * What the agent observed from its `verifyExpectation` checks, to compare with what replay observes. The checked
 * locator, value and count are the tool's own input, echoed back unchanged by the tool, so they are taken from
 * there; only the outcome (status, detail, what it found, the numbers at first) comes from the recorded result.
 */
export function expectedObservations(steps: readonly ReplayableStep[]): ExpectationObservation[] {
  return steps.flatMap((step) => {
    const recorded = step.result?.expectation;
    if (step.toolCall?.name !== 'verifyExpectation' || step.error || !recorded) return [];
    const input = step.toolCall.input as {
      expectationIndex: number;
      assertion: ExpectationObservation['assertion'];
      locator?: string;
      value?: string;
      expectedCount?: number;
    };
    return [
      {
        expectationIndex: input.expectationIndex,
        status: recorded.status,
        assertion: input.assertion,
        locator: input.locator,
        value: input.value,
        expectedCount: input.expectedCount,
        ...(recorded.found ? { found: recorded.found } : {}),
        ...(recorded.numbersAtFirst ? { numbersAtFirst: recorded.numbersAtFirst } : {}),
        detail: recorded.detail,
      },
    ];
  });
}

/** What a replay of a scenario derived from a flow looks for, once the response it changes was given to the page. */
export interface ReplayScenario {
  expectation: ResponseExpectation;
  source: { selector: ResponseFixtureSelector; isMatched: () => boolean };
}

export interface ReplayOptions {
  /** Must be the mode the flow was verified with, or a flow of another mode could never be reproduced. */
  mode?: VerificationMode | VerificationMode[];
  recorder?: EvidenceRecorder;
  /** What the checks of the flow found when it was explored. */
  expectedExpectations?: ExpectationObservation[];
  scenario?: ReplayScenario;
  logger?: Logger;
  getBlockedRequests?: () => readonly BlockedRequest[];
  /** Called whenever a replayed action switches the active page (a new tab, a reopened browser), to apply again whatever
   * is page-scoped, such as the listeners of the evidence recorder. (The safety guard is context-wide and covers every
   * page of its context.) */
  onActivePageChange?: (page: Page) => Promise<void>;
  /** Kept pointed at the tabs of this replay, so that a popup listener attached before it starts can register a tab the
   * application opens on its own, for a later switchTab to it. */
  tabRegistryHandle?: TabRegistryHandle;
  /** The same policies and browser services exploration ran with: request safety (including direct apiRequest calls), the
   * upload directory, and the lifecycle that prepares replacement contexts/pages. */
  runtime?: ToolRuntime;
  /** Gives the steps the numbers that the records of this replay get. Without it they keep the recorded ones. */
  createdNumbers?: CreatedNumberReader;
}

/** Re-executes a fixed action sequence without a model and reports whether it reproduces the outcome that the exploration
 * verified. */
export async function replay(page: Page, actions: ReplayAction[], options: ReplayOptions = {}): Promise<ReplayResult> {
  const { mode = 'completion', recorder, expectedExpectations = [], scenario, logger } = options;
  const { getBlockedRequests, onActivePageChange, runtime, createdNumbers } = options;
  const { tabRegistryHandle = { tabs: new Map() } } = options;
  const flowStartUrl = page.url();
  const flowStartSnapshot = await captureSnapshot(page);
  const replayNetworkStart = recorder?.network.length ?? 0;
  const replayRuntimeErrorStart = recorder?.runtimeErrors.length ?? 0;
  const finalPage = new FinalPageMarks(flowStartUrl, replayNetworkStart, replayRuntimeErrorStart);
  const start = { url: flowStartUrl, snapshot: flowStartSnapshot };
  tabRegistryHandle.tabs = new Map([['tab-0', page]]);
  const steps: StepResult[] = [];
  // Same scope `stability` mode uses during discovery (see `looksLikeStability` in verification.ts):
  // only the burst step(s)' own network, not the whole flow's.
  const bursts: BurstRecord[] = [];
  let variantExpectationResult: import('../agent/tools.js').ToolCallResult | undefined;
  let variantExpectationStep: number | undefined;
  let finalUrl = flowStartUrl;
  const blockedBefore = getBlockedRequests?.().length ?? 0;
  const blockedSinceStart = () => getBlockedRequests?.().slice(blockedBefore) ?? [];

  const pageFaults = (emptyFault?: PageFaultSighting): PageFaultSighting[] => [
    ...pageFaultSightings(start, steps).filter(({ fault }) => !isEmptyFault(fault)),
    ...(emptyFault ? [emptyFault] : []),
  ];
  const sourceMatched = () => scenario?.source.isMatched() ?? true;
  // Evaluated directly, not through the `verifyExpectation` tool: that goes through the tool dispatcher, which
  // discards any handler a recorded step armed for the next one (a dialog answer, a simulated failure) and so
  // would change how the recorded steps run. Between steps it reads the page once; after the last step it waits
  // for a late render, the only point at which the outcome can still be on its way.
  const checkVariantExpectation = async (step: number, isLastCheck: boolean): Promise<void> => {
    if (!scenario || variantExpectationResult || !sourceMatched()) return;
    const expectationResult = await verifyExpectation(
      page,
      {
        expectationIndex: 1,
        assertion: scenario.expectation.assertion,
        locator: scenario.expectation.locator,
        value: scenario.expectation.value,
      },
      isLastCheck ? ACTION_TIMEOUT_MS : 0,
      // The planner picked this locator for a response the replay is about to change; whether the base flow
      // ever saw it is not something the variant's own check can know.
      { usesEarlierPages: false },
    );
    if (expectationResult.expectation?.status === 'met') {
      variantExpectationResult = expectationResult;
      variantExpectationStep = step;
    }
  };

  // A response can be consumed while the initial page is loading, before the first recorded action.
  // Evaluate it against the captured initial state, but only after the fixture matcher confirms it.
  await checkVariantExpectation(-1, actions.length === 0);

  createdNumbers?.observe(start, -1);
  for (const [index, recorded] of actions.entries()) {
    let action = recorded;
    logger?.debug('replay.step_started', 'Replay action started', {
      stepIndex: index,
      action: action.name,
      input: action.input,
    });
    const networkBeforeStep = recorder?.network.length ?? 0;
    const runtimeErrorsBeforeStep = recorder?.runtimeErrors.length ?? 0;
    try {
      const timeoutMs = stepTimeoutMs(action);
      page.setDefaultTimeout(timeoutMs);
      if (createdNumbers) action = { ...action, input: await createdNumbers.renew(action.input, page, toStepResult) };
      // The page to go on with is kept out of the result, which is written down with the steps.
      const { activePage, ...result } = await executeToolCall(page, action, tabRegistryHandle.tabs, {
        ...runtime,
        checkTimeoutMs: timeoutMs,
        ...(onlyChecks(action.name)
          ? { exploredCheck: expectedExpectations[steps.filter(({ expectation }) => expectation).length] }
          : {}),
      });
      steps.push(result);
      if (showsBrokenPage(result)) throw new Error('The page crashed or stopped responding.');
      createdNumbers?.observe(result, index);
      finalUrl = result.url;
      finalPage.actionFinished(result.url, networkBeforeStep, runtimeErrorsBeforeStep);
      if (activePage) {
        page = activePage;
        await onActivePageChange?.(page);
      }
      if (action.name === 'burst') {
        bursts.push({
          network: recorder?.network.slice(networkBeforeStep) ?? [],
          checksBefore: steps.filter(({ expectation }) => expectation).length,
        });
      }
      await checkVariantExpectation(index, index === actions.length - 1);
      logger?.debug('replay.step_completed', 'Replay action completed', {
        stepIndex: index,
        action: action.name,
        url: result.url,
      });
    } catch (err) {
      logger?.debug('replay.step_failed', 'Replay action failed', {
        stepIndex: index,
        action: action.name,
        error: (err as Error).message,
      });
      return {
        reproduced: false,
        verificationPassed: false,
        start,
        finalUrl,
        steps,
        expectationsReproduced: false,
        finalSnapshot: steps[steps.length - 1]?.snapshot ?? flowStartSnapshot,
        pageFaults: pageFaults(),
        failedAt: { step: index + 1, action: action.name, error: (err as Error).message },
        sameResult: false,
        uncheckedRepeats: [],
        blockedRequests: blockedSinceStart(),
        finalPage: page,
        variantSourceMatched: scenario ? sourceMatched() : undefined,
      };
    }
  }

  const finalSnapshot = steps[steps.length - 1]?.snapshot ?? flowStartSnapshot;
  const replayedExpectations = steps.flatMap((step) => (step.expectation ? [step.expectation] : []));
  const expectationsReproduced =
    (createdNumbers?.fill(expectedExpectations) ?? expectedExpectations).every((expected, index) => {
      const actual = replayedExpectations[index];
      return Boolean(
        actual &&
        actual.expectationIndex === expected.expectationIndex &&
        // A check that could not be decided says nothing a replay could contradict.
        (expected.status === 'unknown' || actual.status === expected.status) &&
        actual.assertion === expected.assertion &&
        actual.locator === expected.locator &&
        actual.value === expected.value &&
        actual.expectedCount === expected.expectedCount,
      );
    }) && replayedExpectations.length === expectedExpectations.length;
  // A derived scenario's own expectation is counted alongside the recorded ones, so it can carry the verdict:
  // a variant is meant to end differently from its base flow (an out-of-stock response never reaches the
  // order confirmation the base flow ends on), so the base persona's mode cannot be required of it. What
  // keeps this from confirming a variant for free is causality, not the mode: the expectation is only
  // evaluated once the patched response was applied, and the variant runner also requires that the UI
  // actually differs from the baseline replay.
  const verificationPassed = verifyFlow(mode, {
    flowStartUrl,
    flowStartSnapshot,
    finalUrl,
    finalSnapshot,
    network: recorder?.network.slice(replayNetworkStart) ?? [],
    burstNetwork: networkOfBursts(bursts),
    snapshots: steps.map((step) => step.snapshot),
    usedFrames: usedFramesOf(steps),
    completedDownloads: steps.filter((step) => step.download).length,
    runtimeErrors: recorder?.runtimeErrors.slice(replayRuntimeErrorStart) ?? [],
    finalPage: finalPage.of(recorder?.network ?? [], recorder?.runtimeErrors ?? []),
    expectations: [
      ...replayedExpectations,
      ...(variantExpectationResult?.expectation ? [variantExpectationResult.expectation] : []),
    ],
  });
  const blockedRequests = blockedSinceStart();
  const variantSourceMatched = scenario ? sourceMatched() : undefined;
  const variantExpectationReproduced = !scenario || variantExpectationResult?.expectation?.status === 'met';
  const sameResult =
    expectationsReproduced && verificationPassed && variantSourceMatched !== false && variantExpectationReproduced;
  const reproduced = sameResult && blockedRequests.length === 0;
  if (scenario && !variantSourceMatched) {
    logger?.debug('response_variant.source_not_observed', 'Variant source response was not observed during replay', {
      method: scenario.source.selector.method,
      sourceUrl: scenario.source.selector.url,
      occurrence: scenario.source.selector.occurrence,
    });
  }
  // Only the page the flow ended on is looked at for this long: waiting between steps would change how they run. A page
  // of a scenario is left out, because Appwalk changed what the server answered.
  const emptyFault =
    recorder && !scenario && blockedRequests.length === 0
      ? await emptyFinalPage(page, flowStartUrl, () => finalPage.of(recorder.network, recorder.runtimeErrors))
      : undefined;
  logger?.debug('replay.completed', 'Replay verification completed', {
    reproduced,
    verificationPassed,
    expectationsReproduced,
    variantSourceMatched,
    variantExpectationObserved: variantExpectationResult?.expectation?.status === 'met',
    safetyBlocked: blockedRequests.length,
    steps: steps.length,
    finalUrl,
  });
  return {
    reproduced,
    verificationPassed,
    start,
    finalUrl,
    steps,
    expectationsReproduced,
    finalSnapshot,
    pageFaults: pageFaults(emptyFault),
    finalPage: page,
    sameResult,
    uncheckedRepeats: uncheckedRepeats(bursts, replayedExpectations, flowOrigins(flowStartUrl, finalUrl)),
    blockedRequests,
    variantExpectationResult,
    variantExpectationStep,
    variantSourceMatched,
  };
}

/**
 * The fault of a final page that shows nothing and keeps showing nothing. An empty main area next to a menu can be
 * meant (nothing is selected yet), so it counts only when the application failed on the way to this page.
 */
async function emptyFinalPage(
  page: Page,
  flowStartUrl: string,
  finalPageRecords: () => ReturnType<FinalPageMarks['of']>,
): Promise<PageFaultSighting | undefined> {
  const url = page.url();
  const origins = flowOrigins(flowStartUrl, flowStartUrl);
  if (!isFlowRequest(url, origins)) return undefined;
  const fault = await lastingEmptyFault(page);
  if (!fault) return undefined;
  const { network, runtimeErrors } = finalPageRecords();
  const failed =
    network.some((entry) => !entry.simulated && (entry.status ?? 0) >= 400 && isFlowRequest(entry.url, origins)) ||
    runtimeErrors.some((error) => error.kind === 'page_error' && isApplicationError(error));
  return fault === 'blank' || failed ? { fault, url } : undefined;
}

/** Detects a response variant that changed an observable intermediate page, even if the flow ends on the same screen. */
export function hasObservableReplayDifference(base: ReplayResult, candidate: ReplayResult): boolean {
  const usedFrames = usedFramesOf([...base.steps, ...candidate.steps]);
  const relevant = (snapshot: string): string => withOnlyFrames(snapshot, usedFrames);
  if (base.finalUrl !== candidate.finalUrl) return true;
  if (relevant(base.finalSnapshot) !== relevant(candidate.finalSnapshot)) return true;
  if (base.steps.length !== candidate.steps.length) return true;
  return candidate.steps.some((step, index) => {
    const original = base.steps[index];
    return !original || original.url !== step.url || relevant(original.snapshot) !== relevant(step.snapshot);
  });
}
