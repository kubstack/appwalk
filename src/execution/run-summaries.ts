import { isMeasured } from '../expectation-matchers.js';
import type { FlowResult } from '../agent/loop-types.js';
import { PERSONAS, type Persona, type PersonaIntent } from '../agent/personas.js';
import { performedAnyAction, performedCoreAction } from '../agent/verification.js';
import { isFlowRequest } from '../agent/state-change.js';
import { isApplicationError } from '../evidence/application-error.js';
import type { NetworkEntry, RuntimeErrorEntry } from '../evidence/recorder.js';
import { tellPageFault, type PageFaultSighting } from '../verify/page-fault-sightings.js';
import type { ReportFlow, ReportRuntimeError, ReportSafety, ReportStopReason } from '../report/contract.js';
import { isInfrastructureUrl } from '../url.js';
import type { ExpectationObservation } from '../types.js';
import { distinctRequests } from '../safety/guard.js';
import type { ChangedData } from '../verify/changed-data.js';
import type { ReplayResult } from '../verify/replay.js';
import type { FlowFinding, SafetyEvent } from './run-types.js';
import type { ExplorationRun } from './orchestrate.js';

export function emptySafety(): ReportSafety {
  return {
    blockedRequests: 0,
    explorationBlocked: 0,
    replayBlocked: 0,
    byMethod: {},
    samples: [],
    safetyRelatedRuntimeErrors: 0,
    redirectedPastRules: 0,
    redirectSamples: [],
  };
}

export function runOutcome(run: ExplorationRun): {
  personaIntent: PersonaIntent | undefined;
  devicePreset: string | undefined;
  timezone: string | undefined;
  exhausted: boolean;
  stopReason: ReportStopReason;
} {
  const persona = run.args.personaName ? PERSONAS[run.args.personaName] : undefined;
  return {
    personaIntent: persona?.intent,
    devicePreset: persona?.devicePreset,
    timezone: persona?.timezone,
    exhausted: run.discovery?.exhausted ?? false,
    stopReason: run.cancelled ? 'cancelled' : (run.discovery?.stopReason ?? (run.error ? 'error' : 'completed')),
  };
}

/** The first `limit` events that differ in phase, method or URL: a repeated one adds a count, not a line. */
function distinctSamples(events: SafetyEvent[], limit: number): ReportSafety['samples'] {
  const samples: ReportSafety['samples'] = [];
  const seen = new Set<string>();
  for (const { phase, method, url } of events) {
    const key = `${phase}:${method}:${url}`;
    if (seen.has(key) || samples.length >= limit) continue;
    seen.add(key);
    samples.push({ phase, method, url });
  }
  return samples;
}

/**
 * Whether a request the policy stopped (or a redirect carried past it) counts against the run: the one rule the
 * agent's note, the replay check, the warnings and the report all use. A URL rule is the user's own choice of what a
 * run must not reach, so what it covers counts wherever it was going, a WebSocket or another site included. The
 * default block of methods stops every write, but one to another site than the application's (`isFlowRequest`, given
 * its origins: its own and the ones the run allows), such as an analytics service or an error tracker, is no write to
 * the application: counted, it would tell the agent each action was limited and keep every replay on such a site
 * from being confirmed. What a page loads by itself from a site the user left out is missing in the replay as it was
 * in the exploration, so it does not count either, unlike a link that was to open such a site. A beacon a host adds on
 * the application's own origin (`isInfrastructureUrl`) never counts, and neither does what the user said nothing
 * depends on (`ignoreBlocked`), which covers the statistics an application collects on its own origin.
 */
function countsAgainstRun(event: SafetyEvent, origins: ReadonlySet<string>): boolean {
  if (event.ignored || isInfrastructureUrl(event.url)) return false;
  if (event.reason === 'site') return event.loads === 'page';
  return event.reason === 'url' || isFlowRequest(event.url, origins);
}

/** The other sites that pages wanted to load from but may not, each with what was left out. */
export function leftOutSites(events: readonly SafetyEvent[]): string[] {
  const kinds = new Map<string, Set<string>>();
  for (const { reason, url, loads = 'request' } of events) {
    if (reason !== 'site') continue;
    const { origin } = new URL(url);
    kinds.set(origin, (kinds.get(origin) ?? new Set()).add(loads));
  }
  return [...kinds].map(([origin, loads]) => `${origin} (${[...loads].join(', ')})`);
}

/** The blocked requests of one phase that count (`countsAgainstRun`). */
export function blockedRequestsThatCount(
  events: readonly SafetyEvent[],
  phase: SafetyEvent['phase'],
  origins: ReadonlySet<string>,
): SafetyEvent[] {
  return events.filter((event) => event.phase === phase && countsAgainstRun(event, origins));
}

export function summarizeSafety(
  rawEvents: SafetyEvent[],
  rawRedirects: SafetyEvent[],
  origins: ReadonlySet<string>,
  sharedAddress?: string,
): ReportSafety {
  const events = rawEvents.filter((event) => countsAgainstRun(event, origins));
  const byMethod: Record<string, number> = {};
  for (const event of events) byMethod[event.method] = (byMethod[event.method] ?? 0) + 1;
  const redirects = rawRedirects.filter((event) => event.reason === 'site' || countsAgainstRun(event, origins));
  const leftOut = leftOutSites(rawEvents);
  return {
    blockedRequests: events.length,
    explorationBlocked: blockedRequestsThatCount(events, 'exploration', origins).length,
    replayBlocked: blockedRequestsThatCount(events, 'replay', origins).length,
    byMethod,
    samples: distinctSamples(events, 20),
    safetyRelatedRuntimeErrors: 0,
    redirectedPastRules: redirects.length,
    redirectSamples: distinctSamples(redirects, 20),
    ...(leftOut.length > 0 ? { leftOutSites: leftOut } : {}),
    ...(sharedAddress ? { sharedAddress } : {}),
  };
}

/** The errors for the report. One from a page of another site stays in the evidence only: it says nothing about the
 * application. */
export function summarizeRuntimeErrors(
  entries: Array<{ error: RuntimeErrorEntry; phase: 'exploration' | 'replay'; flowIndex?: number }>,
): ReportRuntimeError[] {
  const grouped = new Map<string, ReportRuntimeError>();
  for (const entry of entries) {
    const { error, phase, flowIndex } = entry;
    if (error.foreignPage) continue;
    const key = JSON.stringify([
      phase,
      flowIndex,
      error.kind,
      error.message,
      error.method,
      error.url,
      error.status,
      error.safetyRelated,
      error.lifecycle,
      error.simulated,
    ]);
    const existing = grouped.get(key);
    if (existing) {
      existing.occurrences += 1;
      continue;
    }
    grouped.set(key, { ...error, phase, flowIndex, occurrences: 1 });
  }
  return [...grouped.values()];
}

export function classifyReplayFailure(
  result: ReplayResult,
  runtimeErrors: RuntimeErrorEntry[],
): NonNullable<ReportFlow['replayFailure']>['cause'] {
  // A password field on the page, not a "Sign in" link somewhere in its header.
  const authenticationSnapshot = /\btextbox\b[^\n]*(?:password|passwd)/i.test(result.finalSnapshot);
  const unauthorizedResponse = runtimeErrors.some(
    (error) =>
      !error.foreignPage &&
      (error.status === 401 || error.status === 403 || /status(?: of)? (?:401|403)/i.test(error.message)),
  );
  if (/\/login(?:[/?#]|$)/i.test(result.finalUrl) || authenticationSnapshot || unauthorizedResponse)
    return 'authentication';
  if (/loading|skeleton|spinner/i.test(result.finalSnapshot)) return 'loading';
  // A request the guard blocked is the safety policy at work, whatever error the browser raised for it.
  if (result.blockedRequests.length > 0) return 'safety';
  if (
    runtimeErrors.some(
      (error) => isApplicationError(error) && (error.kind === 'http_error' || error.kind === 'request_failed'),
    )
  )
    return 'request';
  if (result.failedAt) return 'action';
  if (!result.expectationsReproduced) return 'expectation';
  return 'verification';
}

/**
 * A challenge-mode "confirmed" finding must be backed by some positive evidence — an expectation
 * check that held or failed, a failed (4xx/5xx) request, or a recorded runtime error — not just silence.
 * A check recorded as unknown is silence too: it says no reliable signal was found.
 * Without this, a flow that never observed anything at all (e.g. two bare navigates with no
 * `waitFor`/`verifyExpectation`) trivially "passes" on every replay, since replaying the same
 * non-observation reproduces the same non-observation. Navigation noise and errors caused by the safety guard say nothing about the
 * application, so they are not evidence; nor does anything that failed on a page of another site, nor a request to another site (an analytics beacon), by the rule that
 * decides which requests belong to a flow (`isFlowRequest`, given the flow's origins).
 */
export function hasMinimumChallengeEvidence(
  expectedExpectations: readonly ExpectationObservation[],
  network: NetworkEntry[],
  runtimeErrors: RuntimeErrorEntry[],
  origins: ReadonlySet<string>,
): boolean {
  return (
    expectedExpectations.some((expectation) => expectation.status !== 'unknown') ||
    network.some(
      (entry) =>
        !entry.simulated &&
        !entry.foreignPage &&
        entry.status !== undefined &&
        entry.status >= 400 &&
        isFlowRequest(entry.url, origins),
    ) ||
    runtimeErrors.some(
      (error) => isApplicationError(error) && (error.url === undefined || isFlowRequest(error.url, origins)),
    )
  );
}

/** Why a replay in which the safety policy blocked something settles nothing. */
export function limitedBySafety({ blockedRequests, sameResult }: ReplayResult): string {
  const notSent = distinctRequests(blockedRequests).join(', ');
  return sameResult
    ? `The replay came to the same result, but the safety policy did not send everything: ${notSent}.`
    : `The replay was limited by the safety policy, which did not send: ${notSent}.`;
}

/** What the report says about a replay that did not reproduce its flow. */
export function replayFailureOf(
  replay: ReplayResult,
  runtimeErrors: RuntimeErrorEntry[],
  changedData?: ChangedData,
): NonNullable<ReportFlow['replayFailure']> {
  return {
    reason: replay.failedAt
      ? 'A recorded action could not be completed in the clean replay session.'
      : replay.blockedRequests.length > 0
        ? limitedBySafety(replay)
        : !replay.expectationsReproduced
          ? 'The replay did not reproduce the recorded expectation signals.'
          : 'The replay did not reach the recorded verification state.',
    cause: classifyReplayFailure(replay, runtimeErrors),
    step: replay.failedAt?.step,
    action: replay.failedAt?.action,
    error: replay.failedAt?.error,
    lastUrl: replay.finalUrl,
    lastSnapshot: replay.finalSnapshot,
    ...(replay.blockedRequests.length > 0 ? { notSent: distinctRequests(replay.blockedRequests) } : {}),
    ...(changedData ? { changedData } : {}),
  };
}

/** What the log says about a replay that did not reproduce its flow. */
export function unconfirmedFlowReason(replay: ReplayResult): string {
  if (replay.failedAt)
    return `replay could not complete the ${replay.failedAt.action} action at step ${replay.failedAt.step}`;
  if (!replay.expectationsReproduced) return 'expected result was not reproduced';
  if (replay.blockedRequests.length > 0) return limitedBySafety(replay);
  return 'expected final state was not reached';
}

/** Why a replay does not confirm the problem an agent reported in an unverified challenge flow, or nothing when it does. */
export function unconfirmedFindingReason(replay: ReplayResult, hasEvidence: boolean): string | undefined {
  if (replay.failedAt) return `step ${replay.failedAt.step}, ${replay.failedAt.action}: ${replay.failedAt.error}`;
  if (replay.blockedRequests.length > 0) return limitedBySafety(replay);
  if (!replay.expectationsReproduced) return 'The replay did not reproduce one or more expectation signals.';
  if (replay.verificationPassed) return 'The replay defended the application on the clean session.';
  if (!hasEvidence)
    return 'The flow recorded no decided expectation check, and no failed request or runtime error of the application — not enough evidence to confirm either way.';
  return undefined;
}

/**
 * Whether a check failed whose rule does not come from the agent: one of an expectation the user wrote, or a
 * measurement with a fixed limit. Replay repeats such a check, and together with the problem the agent reported it
 * needs no other rule. The other checks an agent makes up for itself when the user supplied no expectations do not
 * count.
 */
export function contradictsKnownRule(
  observations: readonly ExpectationObservation[],
  expectations: readonly string[] = [],
): boolean {
  return observations.some(
    ({ status, assertion, expectationIndex }) =>
      status === 'violated' && (isMeasured(assertion) || expectations[expectationIndex - 1] !== undefined),
  );
}

/**
 * The problems agents reported that replay did not confirm. They come from the agent's own words alone, so they are
 * kept apart from confirmed findings, but a problem a persona saw must not be lost in the text of a flow because the
 * flow counted as completed, could not be replayed, or was never replayed at all. The same goes for a page that broke
 * only while it was explored: it may have been the machine, and only a person can tell.
 */
export function suspectedFindings(
  flows: readonly FlowResult[],
  replay: {
    /** Flows that already have a confirmed finding. */
    settled: ReadonlySet<number>;
    replayConfirmed: ReadonlySet<number>;
    unconfirmedReasons: Readonly<Record<number, string>>;
    /** The page that broke in a flow and not again in its replay, by flow. */
    brokenPages?: ReadonlyMap<number, PageFaultSighting>;
  },
): FlowFinding[] {
  return flows.flatMap((flow, flowIndex): FlowFinding[] => {
    const brokenPage = replay.brokenPages?.get(flowIndex);
    const problems = [
      ...(flow.problem === undefined || replay.settled.has(flowIndex) ? [] : [flow.problem]),
      ...(brokenPage ? [tellPageFault(brokenPage)] : []),
    ];
    if (problems.length === 0) return [];
    const failure =
      replay.unconfirmedReasons[flowIndex] ??
      (replay.replayConfirmed.has(flowIndex)
        ? brokenPage
          ? 'The page did not break again when Appwalk repeated the steps.'
          : 'Replay reached the same result, but no rule of Appwalk says that this result is wrong.'
        : 'The flow was not replayed.');
    return [{ flowIndex, status: 'suspected', summary: problems.join(' '), failure }];
  });
}

/**
 * The discovered flows worth replaying: verified ones, plus unverified ones for a challenge persona that
 * performed its defining action, since a condition the application did not meet can itself be a finding, and any flow
 * that came across a faulty page. One the persona ended without having tested anything has no such condition.
 * One whose burst repeated a write that no check looked into is left out as well.
 * A flow in which no action succeeded is never replayed, and neither is an unverified one that lacks the
 * persona's defining action: there is nothing to reproduce, and replay (which applies no gate of its own)
 * could only "confirm" it on the strength of nothing having been tested.
 */
export function selectFlowsForReplay(
  flows: FlowResult[],
  persona: Persona | undefined,
  entriesOfFlow: (flowIndex: number) => ReadonlyArray<{ toolCall?: { name: string }; error?: string }>,
  hasPageFault: (flowIndex: number) => boolean = () => false,
): Array<{ flow: FlowResult; index: number }> {
  return flows
    .map((flow, index) => ({ flow, index }))
    .filter(({ flow, index }) => {
      const entries = entriesOfFlow(index);
      if (!performedAnyAction(entries)) return false;
      if (flow.verified || hasPageFault(index)) return true;
      // Repeating it would only repeat the writes; what is missing is a look at what came of them.
      if (flow.uncheckedRepeats) return false;
      return (
        persona?.intent === 'challenge' &&
        flow.outcome !== 'not_tested' &&
        performedCoreAction(persona.coreActionTypes, entries)
      );
    });
}
