import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import { checksOf, checksOfProblem } from '../agent/flow-checks.js';
import type { FlowResult, LoopResult } from '../agent/loop.js';
import { BROKEN_VALUE_TEXT, faultLabelOf, isBrokenPageFault } from '../browser/page-faults.js';
import { flowOrigins } from '../agent/state-change.js';
import type { EvidenceEntry } from '../evidence/log.js';
import type { EvidenceRecorder } from '../evidence/recorder.js';
import { distinctRequests } from '../safety/guard.js';
import { logError, type Logger } from '../logging/logger.js';
import type { LlmProvider } from '../providers/provider.js';
import type { ReportFlow, ReportResponseVariantAudit } from '../report/contract.js';
import { extractResponseFixtures } from '../response/variants.js';
import { findChangedData, type ChangedData } from '../verify/changed-data.js';
import { CreatedNumberReader, findCreatedNumbers, type CreatedNumberSource } from '../verify/created-numbers.js';
import { failedAnotherWay } from '../verify/failed-another-way.js';
import { renameForReplay, type RenamedReplay } from '../verify/own-names.js';
import {
  expectedObservations,
  extractActions,
  isRepeated,
  type ReplayableStep,
  type ReplayResult,
} from '../verify/replay.js';
import { pageFaultSightings, samePage, type PageFaultSighting } from '../verify/page-fault-sightings.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import type { RunRecord } from './application-exploration.js';
import {
  closeBrowserWithTimeout,
  closeTrackedContexts,
  runningBrowser,
  type FlowBaselineState,
} from './browser-lifecycle.js';
import { toPersistedAddress } from './persisted-entry.js';
import { RestoreDataError } from './restore-data.js';
import { endsSession, executeReplay, type ReplaySetup, SessionStartError } from './replay-execution.js';
import { runResponseVariants } from './response-variant-runner.js';
import { navigateOrLogin, type RunSession } from './run-session.js';
import {
  hasMinimumChallengeEvidence,
  limitedBySafety,
  replayFailureOf,
  selectFlowsForReplay,
  contradictsKnownRule,
  suspectedFindings,
  unconfirmedFindingReason,
  unconfirmedFlowReason,
} from './run-summaries.js';
import {
  codegenStartUrl,
  fixtureBaseId,
  type ConfirmedFlow,
  type ConfirmedPageFault,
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
  /** The faulty pages that a flow and its replay both came across. */
  pageFaults: ConfirmedPageFault[];
  responseVariantAudits: ReportResponseVariantAudit[];
  replayFailures: Record<number, NonNullable<ReportFlow['replayFailure']>>;
  /** What was not sent in the flows that came to the same result all the same, by flow. */
  repeatedWithout: Record<number, NonNullable<ReportFlow['repeatedWithout']>>;
  /** The writes that a burst repeated only in the replay, with no check that looks into them, by flow. */
  uncheckedRepeats: Record<number, string[]>;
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
  createdNumbers: CreatedNumberReader;
}

/** Replays the discovered flows without the model, each in a clean session, and keeps what that confirms. */
export class FlowVerification {
  private readonly results: VerificationResults = {
    confirmedFlows: [],
    replayConfirmedIds: [],
    findings: [],
    pageFaults: [],
    responseVariantAudits: [],
    replayFailures: {},
    repeatedWithout: {},
    uncheckedRepeats: {},
    runtimeErrors: [],
    cancelled: false,
  };
  /** Why replay did not confirm the problem the agent reported, by flow. */
  private readonly unconfirmedReasons: Record<number, string> = {};
  /** The pages the replays so far went through, without secrets. */
  private readonly replayedPages: Array<Pick<StepResult, 'url' | 'snapshot'>> = [];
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
          this.browser = await runningBrowser(this.browser, lifecycle);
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

  /** `again` is on for a flow whose first replay lost its browser. */
  private async verifyFlow(flow: FlowResult, index: number, again = false): Promise<void> {
    this.session.phase = 'replay';
    const { entries, steps } = this.record.ofFlow(index);
    // What the flow created while it was explored is still in the application, so replay creates it under a new name.
    const walk = this.record.entries.flatMap(({ result }) => (result ? [result] : []));
    const renamed = renameForReplay(steps, entries, flow, walk);
    const logger = this.session.logger.child({ flowIndex: index + 1 });
    const createdNumbers = new CreatedNumberReader(
      findCreatedNumbers(
        entries.map(({ toolCall, error, network }, at) => ({
          toolCall: toolCall && renamed.steps[at]!.toolCall,
          error,
          network,
          result: renamed.steps[at]!.result,
        })),
        flow,
        renamed.freshPart,
      ),
      renamed.freshPart,
      [...walk, ...this.replayedPages],
    );
    const replay: FlowReplay = { flow, index, logger, entries, steps, renamed, createdNumbers };

    let replayed: Awaited<ReturnType<FlowVerification['replay']>>;
    try {
      replayed = await this.replay(replay);
    } catch (error) {
      if (error instanceof RestoreDataError)
        return this.notReplayed(replay, 'The data could not be restored before the replay.', error);
      if (this.signal?.aborted) {
        this.results.cancelled = true;
        return;
      }
      const browserLost = !this.browser?.isConnected();
      if (browserLost) {
        this.session.browserLosses.push({ phase: 'replay', flowIndex: index + 1 });
        logger.warn(`The browser was gone while flow ${index + 1} was replayed`);
        if (!again && !this.signal?.aborted) {
          this.browser = await this.session.lifecycle.launchBrowser();
          return this.verifyFlow(flow, index, true);
        }
      }
      // What went wrong here says nothing about the other flows, which get sessions of their own.
      const reason = browserLost
        ? 'The browser was gone during the replay, also when it was started anew.'
        : error instanceof SessionStartError
          ? 'The clean session for the replay could not be started.'
          : 'The replay was stopped by an error.';
      return this.notReplayed(replay, reason, error as Error);
    }
    const { result, recorder } = replayed;
    const changedData = this.changedData(replay, result);
    const { problemChecks, anotherWay } = this.repeatedProblemChecks(replay, result);
    // An unverified challenge flow is replayed for the problem it may show: the application did not meet its condition.
    const findingCandidate = this.session.persona?.intent === 'challenge' && !flow.verified;
    const problemConfirmed = findingCandidate && !anotherWay && this.confirmsFinding(replay, result, recorder);
    const ruleBroken =
      flow.problem !== undefined &&
      result.reproduced &&
      contradictsKnownRule(problemChecks, this.session.args.expectations);
    const faults = this.repeatedFaults(flow, index, result);
    const reported = faults.filter((fault) => reportsPageFault(flow, problemChecks, fault));
    this.results.pageFaults.push(
      ...faults.map((sighting) => ({
        flowIndex: index,
        sighting,
        ...(reported.includes(sighting) ? { reported: flow.problem } : {}),
      })),
    );
    if (faults.length > 0) logger.warn(`Flow ${index + 1}: the replay came across the same faulty page`);
    // A problem that is the fault of the page is told with that fault, and not a second time.
    if (reported.length === 0 && (problemConfirmed || ruleBroken)) this.addConfirmedFinding(replay);
    if (problemConfirmed) {
      // Without a check that failed, a test would have nothing to fail on while the problem is there.
      if (problemChecks.length > 0) this.keepConfirmed(replay, result);
      return;
    }
    if (anotherWay) {
      if (reported.length > 0) return;
      this.unconfirmedReasons[index] = anotherWay;
      logger.warn(`Flow ${index + 1} not confirmed: ${anotherWay}`);
      return;
    }
    if (flow.outcome === 'not_tested') {
      if (faults.some(({ fault }) => isBrokenPageFault(fault))) return;
      this.unconfirmedReasons[index] = result.failedAt
        ? `The replay stopped before it, at step ${result.failedAt.step}: ${result.failedAt.error}`
        : 'The page did not break again when Appwalk repeated the steps.';
      logger.warn(`Flow ${index + 1} not confirmed: the persona could not tell whether it works`);
      return;
    }
    if (flow.outcome === 'as_expected' && result.uncheckedRepeats.length > 0) {
      this.results.uncheckedRepeats[index] = result.uncheckedRepeats;
      logger.warn(
        `Flow ${index + 1} not confirmed: nothing in it checks what these repeated requests made: ${result.uncheckedRepeats.join(', ')}`,
      );
      return;
    }
    if (!result.reproduced) {
      if (reported.length > 0) return;
      if (result.sameResult && flow.verified) {
        this.results.repeatedWithout[index] = distinctRequests(result.blockedRequests);
        this.unconfirmedReasons[index] = limitedBySafety(result);
      } else this.results.replayFailures[index] = replayFailureOf(result, recorder.runtimeErrors, changedData);
      const why = changedData ? '; the data of the application had probably changed since it was explored' : '';
      logger.warn(`Flow ${index + 1} not confirmed: ${unconfirmedFlowReason(result)}${why}`);
      return;
    }
    if (!flow.verified) {
      // Only the replay verified this flow, not its discovery, so it is no regression coverage either.
      logger.warn(`Flow ${index + 1} not confirmed: it verified in the replay but not when it was discovered`);
      return;
    }
    logger.success(`Flow ${index + 1} replay confirmed`);
    const confirmed = this.keepConfirmed(replay, result);
    await this.tryResponseScenarios(replay, confirmed, result);
    await closeTrackedContexts(this.contexts, logger, `flow ${index + 1} finalization`);
  }

  private notReplayed({ flow, index, logger }: FlowReplay, reason: string, { message }: Error): void {
    this.results.replayFailures[index] = { reason, error: message, lastUrl: flow.startUrl, lastSnapshot: '' };
    logger.warn(`Flow ${index + 1} not confirmed: ${reason} ${message}`);
  }

  private async replay(replay: FlowReplay): Promise<{ result: ReplayResult; recorder: EvidenceRecorder }> {
    const { renamed, createdNumbers, index } = replay;
    const { args, runId } = this.session;
    const execution = await executeReplay(this.replaySetup(replay), {
      actions: extractActions(renamed.steps),
      expectedExpectations: expectedObservations(renamed.steps),
      label: `flow ${index + 1}`,
      tracePath: args.trace ? join(args.output, 'traces', `${runId}-flow-${index + 1}.zip`) : undefined,
      createdNumbers,
    });
    this.browser = execution.replayBrowser;
    const { replayResult: result, replayRecorder: recorder } = execution;
    // A step that closes the browser itself and then fails is the failure of that step.
    if (result.failedAt && result.failedAt.action !== 'reopenBrowser' && !this.browser.isConnected())
      throw new Error(result.failedAt.error);
    this.results.runtimeErrors.push(
      ...recorder.runtimeErrors.map((error) => ({ error, phase: 'replay' as const, flowIndex: index + 1 })),
    );
    return { result, recorder };
  }

  /** What the replay found already changed. Its pages are then kept, for the replays after it to be compared with. */
  private changedData({ flow, index, entries, renamed }: FlowReplay, result: ReplayResult): ChangedData | undefined {
    const { redactor } = this.session;
    const pagesOf = (explored: readonly EvidenceEntry[]) =>
      explored.flatMap(({ result: page, network }) => (page ? [{ ...page, network }] : []));
    const withoutSecrets = ({ url, snapshot }: Pick<StepResult, 'url' | 'snapshot'>) =>
      redactor.redact({ url, snapshot }) as Pick<StepResult, 'url' | 'snapshot'>;
    const replayed = [result.start, ...result.steps].map(withoutSecrets);
    const changed = result.sameResult
      ? undefined
      : findChangedData({
          before: pagesOf(this.record.entries.filter(({ flowIndex }) => flowIndex < index)),
          explored: [
            withoutSecrets({ url: flow.startUrl, snapshot: flow.startSnapshot }),
            ...pagesOf(entries.filter(isRepeated)),
          ],
          after: pagesOf(this.record.entries.filter(({ flowIndex }) => flowIndex > index)),
          earlierReplays: this.replayedPages,
          replayed,
          ownNames: renamed.ownNames,
        });
    this.replayedPages.push(...replayed);
    return changed;
  }

  /** What every replay of a flow is given, whether of the flow itself or of a scenario derived from it. */
  private replaySetup({ flow, index, logger }: FlowReplay): ReplaySetup {
    const { session } = this;
    if (!this.browser) throw new Error('Replay browser was not initialized.');
    return {
      replayBrowser: this.browser,
      flow,
      flowIndex: index,
      args: session.args,
      persona: session.persona,
      redactor: session.redactor,
      flowLogger: logger,
      guardOptions: session.guardOptions,
      uploadInputs: session.uploadInputs,
      baselineStorageState: this.baselineStorageState,
      signInAgain: session.signsInEveryFlow || session.restoresData || endsSession(this.record.entries),
      restoreData: () => session.restoreData(logger),
      getBlockedRequests: () => session.blockedRequests('replay'),
      navigateOrLogin,
      setActiveRecorder: (recorder: EvidenceRecorder) => {
        session.activeRecorder = recorder;
      },
      trackedContexts: this.contexts,
      browsers: session.browsers,
    };
  }

  /**
   * The failed checks of the reported problem without the ones that failed in the replay for a reason of its own, and
   * that reason when none is left: then the replay did not show the problem.
   */
  private repeatedProblemChecks(
    { flow, renamed }: FlowReplay,
    result: ReplayResult,
  ): { problemChecks: ExpectationObservation[]; anotherWay?: string } {
    const failed = checksOfProblem(renamed.steps, flow.problemChecks);
    if (flow.problem === undefined || !result.expectationsReproduced || result.blockedRequests.length > 0)
      return { problemChecks: expectedObservations(failed) };
    const checks = checksOf(renamed.steps);
    const repeated = result.steps.flatMap(({ expectation }) => (expectation ? [expectation] : []));
    const compared = expectedObservations(failed).map((check, at) => ({
      check,
      reason: failedAnotherWay(check, repeated[checks.indexOf(failed[at]!)]),
    }));
    const problemChecks = compared.flatMap(({ check, reason }) => (reason === undefined ? [check] : []));
    return { problemChecks, ...(problemChecks.length === 0 ? { anotherWay: compared[0]?.reason } : {}) };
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

  /** The faulty pages the persona came across in a flow. */
  private exploredFaults(flow: FlowResult, index: number): PageFaultSighting[] {
    const pages = this.record.ofFlow(index).entries.flatMap(({ result }) => (result ? [result] : []));
    return pageFaultSightings({ url: flow.startUrl, snapshot: flow.startSnapshot }, pages).filter(
      ({ fault }) => !(fault === 'broken-value' && this.typedBrokenValue()),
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
    return this.exploredFaults(flow, index).flatMap((explored) => {
      const repeated = result.pageFaults.find((sighting) => samePage(explored, sighting));
      if (!repeated) return [];
      // Whether a broken page crashed or froze can change, so it is told as the persona saw it.
      return [isBrokenPageFault(explored.fault) ? explored : { ...repeated, url: explored.url }];
    });
  }

  /** The page that broke in each flow without a replay in which it did so again. */
  private unrepeatedBrokenPages(flows: readonly FlowResult[]): Map<number, PageFaultSighting> {
    const repeated = (index: number): boolean =>
      this.results.pageFaults.some(
        ({ flowIndex, sighting }) => flowIndex === index && isBrokenPageFault(sighting.fault),
      );
    return new Map(
      flows.flatMap((flow, index) => {
        const broken = this.exploredFaults(flow, index).find(({ fault }) => isBrokenPageFault(fault));
        return broken && !repeated(index) ? [[index, broken] as const] : [];
      }),
    );
  }

  private addConfirmedFinding({ flow, index, logger }: FlowReplay): void {
    this.results.findings.push({ flowIndex: index, status: 'confirmed', summary: flow.problem! });
    logger.warn(`Flow ${index + 1}: finding confirmed`);
  }

  /** Keeps a flow that the replay repeated, for its test. */
  private keepConfirmed(replay: FlowReplay, result: ReplayResult): ConfirmedFlow {
    const confirmed = this.confirmedFlow(replay, result);
    this.results.replayConfirmedIds.push(replay.index + 1);
    this.results.confirmedFlows.push(confirmed);
    return confirmed;
  }

  private confirmedFlow(
    { flow, index, entries, renamed, createdNumbers }: FlowReplay,
    result: ReplayResult,
  ): ConfirmedFlow {
    const { args, guardOptions, persona, redactor, runId, secrets } = this.session;
    const checks = result.steps.flatMap(({ expectation }) => expectation ?? []);
    const changeChecks = checks.flatMap(({ status, asChange }, at) => (status === 'met' && asChange ? [at + 1] : []));
    return {
      name: flow.finalText || 'Flow ' + (index + 1),
      title: flow.title,
      entries,
      ownNames: renamed.ownNames.length > 0 ? renamed.ownNames : undefined,
      createdNumbers: nonEmpty(createdNumbers.sourcesForTest()),
      lastingLocators: Object.keys(renamed.lastingLocators).length > 0 ? renamed.lastingLocators : undefined,
      changeChecks: changeChecks.length > 0 ? changeChecks : undefined,
      startUrl: codegenStartUrl(index, toPersistedAddress(flow.startAddress, redactor, secrets), args.loginUrl),
      responseFixtures: extractResponseFixtures(
        entries,
        guardOptions.originPolicy.allowed,
        args.responseFixtureMaxBytes,
        redactor,
      ),
      origin: 'discovered',
      checksUserExpectations: args.expectations.length > 0,
      reportsProblem: flow.problem !== undefined,
      problemChecks: flow.problemChecks,
      sourceFlowIndex: index,
      fixtureBaseId: fixtureBaseId(runId, index),
      devicePreset: persona?.devicePreset,
      timezone: persona?.timezone,
      account: args.accountName,
      signIn: this.session.signInOf(index),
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
      runId: this.session.runId,
      createPlanner: this.planner,
      signal: this.signal,
      baseFlow,
      actions: extractActions(replay.renamed.stepsAsExplored),
      expectedExpectations: expectedObservations(replay.steps),
      baselineReplayResult: replay.createdNumbers.asExplored(replay.renamed.asExplored(baselineResult)),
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
    const { findings, pageFaults, replayConfirmedIds, replayFailures } = this.results;
    const reportedFaults = pageFaults.filter(({ reported }) => reported !== undefined);
    const failureReasons = Object.entries(replayFailures).map(([index, failure]) => [index, failure.reason]);
    const suspected = suspectedFindings(flows, {
      settled: new Set([...findings, ...reportedFaults].map(({ flowIndex }) => flowIndex)),
      replayConfirmed: new Set(replayConfirmedIds.map((id) => id - 1)),
      unconfirmedReasons: { ...Object.fromEntries(failureReasons), ...this.unconfirmedReasons },
      brokenPages: this.unrepeatedBrokenPages(flows),
    });
    findings.push(...suspected);
    findings.sort((left, right) => left.flowIndex - right.flowIndex);
    if (suspected.length > 0)
      this.session.logger.warn(`${suspected.length} suspected problem(s) to check by hand, see the report`);
  }
}

/**
 * Whether the problem of a flow is this fault of the page: the agent said so, or the checks it named only measure the
 * same. With another failed check next to it, there is a problem of its own to tell.
 */
function reportsPageFault(
  { problem, problemChecks, problemPageFault }: FlowResult,
  checks: readonly ExpectationObservation[],
  { fault }: PageFaultSighting,
): boolean {
  if (problem === undefined) return false;
  // On a page the server failed to make, every check for what belongs there fails, so none tells of another problem.
  if (fault === 'server-error' && problemPageFault === faultLabelOf(fault)) return true;
  const measured = checks.filter(({ assertion }) => assertion === 'fitsWidth');
  // Checks that nobody named may have failed for any reason, so they do not speak against what the agent said.
  if (problemChecks !== undefined && measured.length < checks.length) return false;
  return (
    problemPageFault === faultLabelOf(fault) ||
    (fault === 'wide' && measured.length > 0 && measured.length === checks.length)
  );
}

function nonEmpty(sources: CreatedNumberSource[]): CreatedNumberSource[] | undefined {
  return sources.length > 0 ? sources : undefined;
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
