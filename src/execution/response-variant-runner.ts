import type { Browser, Page } from 'playwright';
import type { EvidenceEntry, EvidenceLog } from '../evidence/log.js';
import {
  applyResponseVariant,
  describeResponseVariant,
  installResponseFixtures,
  responseFixtureMatchesSelector,
  type ResponseFixture,
  type ResponseVariant,
} from '../response/variants.js';
import type { ExpectationObservation } from '../types.js';
import { hasObservableReplayDifference, type ReplayAction, type ReplayResult } from '../verify/replay.js';
import type { ReportResponseScenario, ReportResponseVariantAudit } from '../report/contract.js';
import type { Logger } from '../logging/logger.js';
import { executeReplay, type ReplayPlan, type ReplaySetup } from './replay-execution.js';
import {
  derivedEvidenceEntries,
  problemChecksInScenario,
  proposeResponseVariants,
} from './response-variant-support.js';
import { limitedBySafety } from './run-summaries.js';
import type { ConfirmedFlow, RuntimeErrorPhaseEntry } from './run-types.js';
import { formatTestTitle } from '../codegen/test-title.js';

export interface ResponseVariantRunnerInput extends ReplaySetup {
  baseFlow: ConfirmedFlow;
  runId: string;
  /** The steps of the flow as they were explored: a scenario answers with the responses captured then, which hold the
   * names and numbers used then. */
  actions: ReplayAction[];
  expectedExpectations: ExpectationObservation[];
  baselineReplayResult: ReplayResult;
  responseVariantAudit: ReportResponseVariantAudit;
  createPlanner: Parameters<typeof proposeResponseVariants>[0];
  evidenceLog: EvidenceLog;
  /** The form in which a step is written down: credentials as references, secrets blanked. */
  persist: (entry: EvidenceEntry) => EvidenceEntry;
  /** The execution's cancellation: planning and the variant replays stop when it fires. */
  signal?: AbortSignal;
}

export interface ResponseVariantRunnerResult {
  replayBrowser: Browser;
  confirmedFlows: ConfirmedFlow[];
  runtimeErrorEntries: RuntimeErrorPhaseEntry[];
  /** The cancellation stopped the planning or the replays before every variant had been tried. */
  cancelled: boolean;
}

/** Plans and replays derived response scenarios. The baseline replay is deliberately supplied as
 * data, so this module owns only the variant matrix and its artifacts. */
export async function runResponseVariants(input: ResponseVariantRunnerInput): Promise<ResponseVariantRunnerResult> {
  const { baseFlow, flowIndex, responseVariantAudit: audit, flowLogger, signal } = input;
  const outcome: ResponseVariantRunnerResult = {
    replayBrowser: input.replayBrowser,
    confirmedFlows: [],
    runtimeErrorEntries: [],
    cancelled: false,
  };
  const variants = await planVariants(input);
  if (!variants) return { ...outcome, cancelled: true };

  for (const [variantIndex, variant] of variants.entries()) {
    if (signal?.aborted) {
      outcome.cancelled = true;
      break;
    }
    const scenario: ReportResponseScenario = {
      name: variant.name,
      status: 'not_confirmed',
      ...describeResponseVariant(baseFlow.responseFixtures!, variant),
      expectation: {
        assertion: variant.expectation.assertion,
        locator: variant.expectation.locator,
        value: variant.expectation.value,
      },
    };
    audit.scenarios.push(scenario);
    const refuted = await tryVariant(input, variant, variantIndex, outcome).catch((error: unknown) => {
      const reason = (error as Error).message;
      flowLogger.verbose(`Response scenario "${variant.name}": replay skipped`);
      flowLogger.debug('response_variant.failed', 'Response scenario replay failed', {
        name: variant.name,
        error: reason,
      });
      return reason;
    });
    if (refuted !== undefined) {
      scenario.reason = refuted;
      audit.skipped.push({ name: variant.name, reason: refuted });
      continue;
    }
    audit.confirmed += 1;
    audit.confirmedScenarios.push(variant.name);
    scenario.status = 'confirmed';
    scenario.flowId = scenarioIdOf(input, variantIndex);
    flowLogger.verbose(`Response scenario "${variant.name}" confirmed`);
  }
  flowLogger.verbose(
    `Flow ${flowIndex + 1}: response scenarios accepted=${audit.proposed}, rejected=${audit.plannerRejected}, confirmed=${audit.confirmed}, skipped=${audit.skipped.length}`,
  );
  return outcome;
}

function scenarioIdOf({ runId, flowIndex }: ResponseVariantRunnerInput, variantIndex: number): string {
  return `derived-${runId}-${flowIndex + 1}-${variantIndex + 1}`;
}

/** The variants the model proposes for the flow, none when the planning failed, or undefined when it was cancelled. */
async function planVariants(input: ResponseVariantRunnerInput): Promise<ResponseVariant[] | undefined> {
  const { baseFlow, flowIndex, baselineReplayResult, responseVariantAudit: audit, flowLogger, signal } = input;
  try {
    flowLogger.verbose(`Flow ${flowIndex + 1}: planning response scenarios`);
    const planning = await proposeResponseVariants(
      input.createPlanner,
      baseFlow.name,
      baseFlow.responseFixtures!,
      input.args.responseVariantMax!,
      baselineReplayResult.finalSnapshot,
      baselineReplayResult.steps.map(({ url, snapshot }) => ({ url, snapshot })),
      input.expectedExpectations,
      flowLogger,
      signal,
    );
    audit.plannerCandidates = planning.candidates;
    audit.plannerRejected = planning.rejected;
    audit.plannerRejectionReasons = planning.rejectionReasons;
    audit.plannerReason = planning.reason;
    audit.proposed = planning.variants.length;
    audit.planningStatus = planning.incomplete ? 'incomplete' : 'completed';
    flowLogger.verbose(
      `Flow ${flowIndex + 1}: response planner proposals=${planning.candidates}, accepted=${planning.variants.length}, rejected=${planning.rejected}`,
    );
    if (planning.reason) flowLogger.verbose(`Flow ${flowIndex + 1}: response planner note: ${planning.reason}`);
    return planning.variants;
  } catch (error) {
    // A cancelled planner call is not a planning failure.
    if (signal?.aborted) {
      audit.planningStatus = 'incomplete';
      return undefined;
    }
    const reason = (error as Error).message;
    audit.planningStatus = 'failed';
    audit.plannerReason = reason;
    audit.skipped.push({ name: 'planner', reason });
    flowLogger.warn(`Flow ${flowIndex + 1}: response scenario planning skipped`);
    flowLogger.debug('response_variants.planning_failed', 'Response variant planning failed', { error: reason });
    return [];
  }
}

/** Replays the flow with the response of one variant and keeps what that confirms. Returns why it was not confirmed. */
async function tryVariant(
  input: ResponseVariantRunnerInput,
  variant: ResponseVariant,
  variantIndex: number,
  outcome: ResponseVariantRunnerResult,
): Promise<string | undefined> {
  const { baseFlow, flowIndex, actions, flowLogger } = input;
  const fixtures = applyResponseVariant(baseFlow.responseFixtures!, variant);
  if (!fixtures) return 'The proposed patch did not apply to the captured response.';

  const { replayBrowser, replayResult, replayRecorder } = await executeReplay(
    { ...input, replayBrowser: outcome.replayBrowser },
    {
      actions,
      expectedExpectations: input.expectedExpectations,
      label: `flow ${flowIndex + 1} response variant ${variantIndex + 1}`,
      logger: flowLogger.child({ scenarioId: scenarioIdOf(input, variantIndex) }),
      scenario: scenarioReplay(variant, fixtures, flowLogger),
    },
  );
  outcome.replayBrowser = replayBrowser;
  outcome.runtimeErrorEntries.push(
    ...replayRecorder.runtimeErrors.map((error) => ({ error, phase: 'replay' as const, flowIndex: flowIndex + 1 })),
  );

  const refuted = whyRefuted(replayResult, input.baselineReplayResult);
  if (refuted) {
    flowLogger.verbose(`Response scenario "${variant.name}": ${refuted.summary}`);
    return refuted.reason;
  }
  outcome.confirmedFlows.push(confirmedScenario(input, variant, variantIndex, fixtures, replayResult));
  return undefined;
}

/** Answers with the changed response on every page of the replay, and tells once it was really used. */
function scenarioReplay(
  variant: ResponseVariant,
  fixtures: ResponseFixture[],
  logger: Logger,
): NonNullable<ReplayPlan['scenario']> {
  const selector = { method: variant.sourceMethod, url: variant.sourceUrl, occurrence: variant.sourceOccurrence };
  const prepared = new WeakSet<Page>();
  let matched = false;
  return {
    expectation: variant.expectation,
    source: { selector, isMatched: () => matched },
    preparePage: async (page) => {
      if (prepared.has(page)) return;
      prepared.add(page);
      await installResponseFixtures(page, fixtures, {
        onFixtureApplied: (fixture, requestUrl) => {
          if (!responseFixtureMatchesSelector(fixture, selector)) return;
          matched = true;
          logger.debug('response_variant.source_applied', 'Variant source response was applied', {
            method: fixture.method,
            sourceUrl: fixture.url,
            occurrence: fixture.occurrence,
            requestUrl,
          });
        },
      });
    },
  };
}

/** Why the replay of a scenario confirms nothing, for the report and in short for the log. */
function whyRefuted(result: ReplayResult, baseline: ReplayResult): { reason: string; summary: string } | undefined {
  const expectationMet = result.variantExpectationResult?.expectation?.status === 'met';
  if (!result.reproduced) return { reason: whyNotReproduced(result, expectationMet), summary: 'replay failed' };
  if (!expectationMet) {
    return {
      reason: 'The derived expectation was not observed after the source response was applied.',
      summary: 'expectation not observed',
    };
  }
  if (!hasObservableReplayDifference(baseline, result)) {
    return {
      reason: 'The response patch caused no observable UI difference.',
      summary: 'no observable UI difference',
    };
  }
  return undefined;
}

function whyNotReproduced(result: ReplayResult, expectationMet: boolean): string {
  if (result.failedAt) return `Replay failed at step ${result.failedAt.step}: ${result.failedAt.error}`;
  if (result.blockedRequests.length > 0) return limitedBySafety(result);
  if (result.variantSourceMatched === false) return 'The source response was not observed during replay.';
  if (!expectationMet) return 'The derived expectation was not observed after the source response was applied.';
  return result.expectationsReproduced
    ? 'Replay did not satisfy the flow verification.'
    : 'Replay did not reproduce the original expectation signals.';
}

/** Writes the steps of a confirmed scenario down and returns the flow its test is generated from. */
function confirmedScenario(
  input: ResponseVariantRunnerInput,
  variant: ResponseVariant,
  variantIndex: number,
  responseFixtures: ResponseFixture[],
  result: ReplayResult,
): ConfirmedFlow {
  const { baseFlow, flowIndex, runId, actions, evidenceLog, persist } = input;
  const scenarioId = scenarioIdOf(input, variantIndex);
  const entries = derivedEvidenceEntries(
    actions,
    result.steps,
    runId,
    flowIndex,
    scenarioId,
    result.variantExpectationResult,
    result.variantExpectationStep,
    {
      expectationIndex: 1,
      assertion: variant.expectation.assertion,
      locator: variant.expectation.locator,
      value: variant.expectation.value,
    },
  ).map((entry) => persist(entry));
  for (const entry of entries) evidenceLog.append(entry);
  return {
    name: `${baseFlow.name} — ${variant.name}`,
    title: `${baseFlow.title ?? formatTestTitle(baseFlow.name)} — ${variant.name}`,
    entries,
    startUrl: baseFlow.startUrl,
    responseFixtures,
    fixtureBaseId: baseFlow.fixtureBaseId,
    baseResponseFixtures: baseFlow.responseFixtures,
    origin: 'derived',
    reportsProblem: baseFlow.reportsProblem,
    problemChecks: problemChecksInScenario(baseFlow.problemChecks, actions, result.variantExpectationStep),
    sourceFlowIndex: flowIndex,
    scenarioId,
    responseVariant: variant,
    devicePreset: baseFlow.devicePreset,
    timezone: baseFlow.timezone,
    account: baseFlow.account,
    signIn: baseFlow.signIn,
  };
}
