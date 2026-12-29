import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import type { FlowResult, LoopResult } from '../agent/loop.js';
import { BROKEN_VALUE_TEXT } from '../browser/page-faults.js';
import { flowOrigins } from '../agent/state-change.js';
import type { EvidenceEntry } from '../evidence/log.js';
import type { EvidenceRecorder } from '../evidence/recorder.js';
import { distinctRequests } from '../safety/guard.js';
import { logError, type Logger } from '../logging/logger.js';
import type { LlmProvider } from '../providers/provider.js';
import type { ReportFlow, ReportResponseVariantAudit } from '../report/contract.js';
import { extractResponseFixtures } from '../response/variants.js';
import { renameForReplay, type RenamedReplay } from '../verify/own-names.js';
import { expectedObservations, extractActions, type ReplayableStep, type ReplayResult } from '../verify/replay.js';
import {
  describePageFault,
  pageFaultSightings,
  samePage,
  type PageFaultSighting,
} from '../verify/page-fault-sightings.js';
import type { RunRecord } from './application-exploration.js';
import { closeBrowserWithTimeout, closeTrackedContexts, type FlowBaselineState } from './browser-lifecycle.js';
import { endsSession, executeReplay, SessionStartError } from './replay-execution.js';
import { runResponseVariants } from './response-variant-runner.js';
import { navigateOrLogin, type RunSession } from './run-session.js';
import {
  hasMinimumChallengeEvidence,
  limitedBySafety,
  replayFailureOf,
  selectFlowsForReplay,
  contradictsUserExpectation,
  suspectedFindings,
  unconfirmedFindingReason,
  unconfirmedFlowReason,
} from './run-summaries.js';
import {
  codegenStartUrl,
  fixtureBaseId,
  type ConfirmedFlow,
  type FlowFinding,
  type RuntimeErrorPhaseEntry,
} from './run-types.js';

/** Creates the model that proposes response scenarios, with the logger of the planning. */
export type ScenarioPlanner = (logger: Logger) => LlmProvider;

/** What the replays of a run established. */
export interface VerificationResults {
  confirmedFlows: ConfirmedFlow[];
  replayConfirmedIds: number[];
  findings: FlowFinding[];
  responseVariantAudits: ReportResponseVariantAudit[];
  replayFailures: Record<number, NonNullable<ReportFlow['replayFailure']>>;
  /** What was not sent in the flows that came to the same result all the same, by flow. */
  repeatedWithout: Record<number, NonNullable<ReportFlow['repeatedWithout']>>;
  runtimeErrors: RuntimeErrorPhaseEntry[];
  /** Why the replays stopped before every flow was verified. */
  error?: string;
  /** The cancellation cut the run short: during exploration, or before every discovered flow was verified. */
  cancelled: boolean;
}

/** One discovered flow with everything its replay needs. */
interface FlowReplay {
  flow: FlowResult;
  index: number;
  logger: Logger;
  entries: EvidenceEntry[];
  /** The steps as they ran, under the names used while exploring. */
  steps: ReplayableStep[];
  renamed: RenamedReplay<ReplayableStep>;
}

/** Replays the discovered flows without the model, each in a clean session, and keeps what that confirms. */
export class FlowVerification {
  private readonly results: VerificationResults = {
    confirmedFlows: [],
    replayConfirmedIds: [],
    findings: [],
    responseVariantAudits: [],
    replayFailures: {},
    repeatedWithout: {},
    runtimeErrors: [],
    cancelled: false,
  };
  /** Why replay did not confirm the problem the agent reported, by flow. */
  private readonly unconfirmedReasons: Record<number, string> = {};
  /** The faulty pages that already have a finding. */
  private readonly reportedFaults: PageFaultSighting[] = [];
  private readonly contexts = new Set<BrowserContext>();
  private browser: Browser | undefined;

  constructor(
    private readonly session: RunSession,
    private readonly record: RunRecord,
    private readonly baselineStorageState: FlowBaselineState,
    private readonly planner: ScenarioPlanner,
    private readonly signal: AbortSignal | undefined,
  ) {}

  async run(discovery: LoopResult): Promise<VerificationResults> {
    const { logger, persona, args } = this.session;
    const found = discovery.flows.length;
    const selected = selectFlowsForReplay(
      discovery.flows,
      persona,
      (index) => this.record.ofFlow(index).steps,
      (index) => this.exploredFaults(discovery.flows[index]!, index).length > 0,
    );
    if (discovery.stopReason === 'cancelled') {
      this.results.cancelled = true;
      logger.warn(`Cancelled: ${found} discovered flow(s) were not verified by replay, so none become tests`);
    } else if (selected.length > 0) {
      logger.phase(`Verifying ${selected.length} of ${found} discovered flow(s) by replay in a clean session`);
      if (args.trace) mkdirSync(join(args.output, 'traces'), { recursive: true });
      await this.verifyAll(selected);
    } else {
      logger.warn('No flows were ready for replay');
    }
    this.addSuspectedFindings(discovery.flows);
    return this.results;
  }

  /** A failure ends the replays but keeps what the ones before it established. */
  private async verifyAll(flows: ReadonlyArray<{ flow: FlowResult; index: number }>): Promise<void> {
    const { logger, lifecycle } = this.session;
    const { results } = this;
    try {
      this.browser = await lifecycle.launchBrowser();
      try {
        for (const { flow, index } of flows) {
          if (this.signal?.aborted) {
            results.cancelled = true;
            logger.warn('Cancelled: the remaining discovered flows were not verified by replay');
            break;
          }
          await this.verifyFlow(flow, index);
        }
      } finally {
        this.session.warnOfBlockedRequests('replay');
        await closeTrackedContexts(this.contexts, logger, 'replay finalization');
        await closeBrowserWithTimeout(this.browser, logger, 'replay');
      }
    } catch (error) {
      results.error = logError(error);
      logger.error(`Replay stopped before all discovered flows were verified: ${results.error}`);
      logger.debug('replay.incomplete', 'Replay stopped with partial results', {
        confirmedFlows: results.confirmedFlows.length,
        replayConfirmed: results.replayConfirmedIds.length,
        findings: results.findings.length,
        error: results.error,
      });
    }
  }

  private async verifyFlow(flow: FlowResult, index: number): Promise<void> {
    this.session.phase = 'replay';
    const { entries, steps } = this.record.ofFlow(index);
    // What the flow created while it was explored is still in the application, so replay creates it under a new name.
    const renamed = renameForReplay(steps, entries, flow);
    const logger = this.session.logger.child({ flowIndex: index + 1 });
    const replay: FlowReplay = { flow, index, logger, entries, steps, renamed };

    let replayed: Awaited<ReturnType<FlowVerification['replay']>>;
    try {
      replayed = await this.replay(replay);
    } catch (error) {
      // What went wrong here says nothing about the other flows, which get sessions of their own in the same browser.
      if (!this.browser?.isConnected()) throw error;
      const reason =
        error instanceof SessionStartError
          ? 'The clean session for the replay could not be started.'
          : 'The replay was stopped by an error.';
      const message = (error as Error).message;
      this.results.replayFailures[index] = {
        reason,
        error: message,
        lastUrl: flow.startUrl,
        lastSnapshot: '',
      };
      logger.warn(`Flow ${index + 1} not confirmed: ${reason} ${message}`);
      return;
    }
    const { result, recorder } = replayed;
    // An unverified challenge flow is replayed for the problem it may show: the application did not meet its condition.
    const findingCandidate = this.session.persona?.intent === 'challenge' && !flow.verified;
    const problemConfirmed = findingCandidate && this.confirmsFinding(replay, result, recorder);
    const expectationBroken =
      flow.problem !== undefined &&
      result.reproduced &&
      contradictsUserExpectation(expectedObservations(renamed.steps), this.session.args.expectations);
    const faults = this.repeatedFaults(flow, index, result);
    if (problemConfirmed || expectationBroken || faults.length > 0)
      this.addConfirmedFinding(replay, faults, problemConfirmed || expectationBroken);
    if (problemConfirmed) return;
    if (!result.reproduced) {
      if (faults.length > 0) return;
      if (result.sameResult && flow.verified) {
        this.results.repeatedWithout[index] = distinctRequests(result.blockedRequests);
        this.unconfirmedReasons[index] = limitedBySafety(result);
      } else this.results.replayFailures[index] = replayFailureOf(result, recorder.runtimeErrors);
      logger.warn(`Flow ${index + 1} not confirmed: ${unconfirmedFlowReason(result)}`);
      return;
    }
    if (!flow.verified) {
      // Only the replay verified this flow, not its discovery, so it is no regression coverage either.
      logger.warn(`Flow ${index + 1} not confirmed: it verified in the replay but not when it was discovered`);
      return;
    }
    logger.success(`Flow ${index + 1} replay confirmed`);
    this.results.replayConfirmedIds.push(index + 1);
    const confirmed = this.confirmedFlow(replay);
    this.results.confirmedFlows.push(confirmed);
    await this.tryResponseScenarios(replay, confirmed, result);
    await closeTrackedContexts(this.contexts, logger, `flow ${index + 1} finalization`);
  }

  private async replay(replay: FlowReplay): Promise<{ result: ReplayResult; recorder: EvidenceRecorder }> {
    const { renamed, index } = replay;
    const execution = await executeReplay({
      ...this.replaySetup(replay),
      actions: extractActions(renamed.steps),
      expectedExpectations: expectedObservations(renamed.steps),
      signInAgain: endsSession(this.record.entries),
    });
    this.browser = execution.replayBrowser;
    const { replayResult: result, replayRecorder: recorder } = execution;
    this.results.runtimeErrors.push(
      ...recorder.runtimeErrors.map((error) => ({ error, phase: 'replay' as const, flowIndex: index + 1 })),
    );
    return { result, recorder };
  }

  /** What every replay of a flow is given, whether of the flow itself or of a scenario derived from it. */
  private replaySetup({ flow, index, logger }: FlowReplay) {
    const { session } = this;
    if (!this.browser) throw new Error('Replay browser was not initialized.');
    return {
      replayBrowser: this.browser,
      flow,
      flowIndex: index,
      runId: session.runId,
      args: session.args,
      persona: session.persona,
      redactor: session.redactor,
      flowLogger: logger,
      guardOptions: session.guardOptions,
      uploadInputs: session.uploadInputs,
      baselineStorageState: this.baselineStorageState,
      getBlockedRequests: () => session.blockedRequests('replay'),
      navigateOrLogin,
      setActiveRecorder: (recorder: EvidenceRecorder) => {
        session.activeRecorder = recorder;
      },
      trackedContexts: this.contexts,
      browsers: session.browsers,
    };
  }

  /** Whether the replay shows the problem the agent reported. If not, the reason is kept for the report. */
  private confirmsFinding(
    { flow, index, renamed }: FlowReplay,
    result: ReplayResult,
    recorder: EvidenceRecorder,
  ): boolean {
    if (flow.problem === undefined) return false;
    const hasEvidence = hasMinimumChallengeEvidence(
      expectedObservations(renamed.steps),
      recorder.network,
      recorder.runtimeErrors,
      flowOrigins(flow.startUrl, result.finalUrl),
    );
    const unconfirmed = unconfirmedFindingReason(result, hasEvidence);
    if (unconfirmed !== undefined) {
      this.unconfirmedReasons[index] = unconfirmed;
      return false;
    }
    return true;
  }

  /** The faulty pages the persona came across in a flow that have no finding yet. */
  private exploredFaults(flow: FlowResult, index: number): PageFaultSighting[] {
    const pages = this.record.ofFlow(index).entries.flatMap(({ result }) => (result ? [result] : []));
    return pageFaultSightings({ url: flow.startUrl, snapshot: flow.startSnapshot }, pages).filter(
      (sighting) =>
        !this.reportedFaults.some((reported) => samePage(reported, sighting)) &&
        !(sighting.fault === 'broken-value' && this.typedBrokenValue()),
    );
  }

  /** Whether the persona itself typed such a text, which the application then only shows back. */
  private typedBrokenValue(): boolean {
    return this.record.entries.some(
      ({ toolCall }) => toolCall?.name === 'fill' && BROKEN_VALUE_TEXT.test(String(toolCall.input.value)),
    );
  }

  /** The ones among them that the replay came across too. */
  private repeatedFaults(flow: FlowResult, index: number, result: ReplayResult): PageFaultSighting[] {
    return this.exploredFaults(flow, index).flatMap(({ url, ...explored }) => {
      const repeated = result.pageFaults.find((sighting) => samePage({ url, ...explored }, sighting));
      return repeated ? [{ fault: repeated.fault, url }] : [];
    });
  }

  /** One finding per flow: what is wrong with its pages, then what the persona reported, marked when only it says so. */
  private addConfirmedFinding(
    { flow, index, logger }: FlowReplay,
    faults: readonly PageFaultSighting[],
    problemConfirmed: boolean,
  ): void {
    this.reportedFaults.push(...faults);
    const reported = flow.problem && (problemConfirmed ? flow.problem : `The persona reported: ${flow.problem}`);
    const summary = [...faults.map(describePageFault), ...(reported ? [reported] : [])].join(' ');
    this.results.findings.push({ flowIndex: index, status: 'confirmed', summary });
    logger.warn(`Flow ${index + 1}: finding confirmed`);
  }

  private confirmedFlow({ flow, index, entries, renamed }: FlowReplay): ConfirmedFlow {
    const { args, guardOptions, persona, redactor, runId } = this.session;
    return {
      name: flow.finalText || 'Flow ' + (index + 1),
      title: flow.title,
      entries,
      ownNames: renamed.ownNames.length > 0 ? renamed.ownNames : undefined,
      startUrl: codegenStartUrl(index, flow.startUrl),
      responseFixtures: extractResponseFixtures(
        entries,
        guardOptions.originPolicy.allowed,
        args.responseFixtureMaxBytes,
        redactor,
      ),
      origin: 'discovered',
      reportsProblem:
        flow.problem !== undefined || this.results.findings.some((finding) => finding.flowIndex === index),
      sourceFlowIndex: index,
      fixtureBaseId: fixtureBaseId(runId, index),
      devicePreset: persona?.devicePreset,
      account: args.accountName,
    };
  }

  /** Replays a confirmed flow on changed responses, when that is enabled and the flow captured any. */
  private async tryResponseScenarios(
    replay: FlowReplay,
    baseFlow: ConfirmedFlow,
    baselineResult: ReplayResult,
  ): Promise<void> {
    const { results } = this;
    const enabled = (this.session.args.responseVariantMax ?? 0) > 0;
    const audit = responseVariantAudit(replay.index, baseFlow, enabled);
    results.responseVariantAudits.push(audit);
    if (!enabled || !baseFlow.responseFixtures?.length) return;
    const variantRun = await runResponseVariants({
      ...this.replaySetup(replay),
      createPlanner: this.planner,
      signal: this.signal,
      baseFlow,
      // A scenario answers with the responses captured while exploring, which hold the names used then.
      actions: extractActions(replay.steps),
      expectedExpectations: expectedObservations(replay.steps),
      baselineReplayResult: replay.renamed.asExplored(baselineResult),
      responseVariantAudit: audit,
      evidenceLog: this.record.evidenceLog,
      persist: this.record.persist,
    });
    this.browser = variantRun.replayBrowser;
    if (variantRun.cancelled) results.cancelled = true;
    results.confirmedFlows.push(...variantRun.confirmedFlows);
    results.runtimeErrors.push(...variantRun.runtimeErrorEntries);
  }

  private addSuspectedFindings(flows: readonly FlowResult[]): void {
    const { findings, replayConfirmedIds, replayFailures } = this.results;
    const failureReasons = Object.entries(replayFailures).map(([index, failure]) => [index, failure.reason]);
    const suspected = suspectedFindings(flows, {
      settled: new Set(findings.map((finding) => finding.flowIndex)),
      replayConfirmed: new Set(replayConfirmedIds.map((id) => id - 1)),
      unconfirmedReasons: { ...Object.fromEntries(failureReasons), ...this.unconfirmedReasons },
    });
    findings.push(...suspected);
    findings.sort((left, right) => left.flowIndex - right.flowIndex);
    if (suspected.length > 0)
      this.session.logger.warn(`${suspected.length} suspected problem(s) to check by hand, see the report`);
  }
}

function responseVariantAudit(
  flowIndex: number,
  { responseFixtures = [] }: ConfirmedFlow,
  enabled: boolean,
): ReportResponseVariantAudit {
  return {
    flowIndex,
    enabled,
    fixturesFound: responseFixtures.length,
    fixtures: responseFixtures.map((fixture) => ({
      method: fixture.method,
      url: fixture.url,
      bytes: JSON.stringify(fixture.body).length,
    })),
    planningStatus: !enabled ? 'not_enabled' : responseFixtures.length > 0 ? 'completed' : 'not_run',
    plannerCandidates: 0,
    plannerRejected: 0,
    plannerRejectionReasons: [],
    proposed: 0,
    confirmed: 0,
    confirmedScenarios: [],
    skipped: [],
    scenarios: [],
  };
}
