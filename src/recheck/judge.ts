import { limitedBySafety } from '../execution/run-summaries.js';
import { describePageFault, samePage, type PageFaultSighting } from '../verify/page-fault-sightings.js';
import { pageFaultsOf } from '../browser/page-faults.js';
import type { StepResult } from '../types.js';
import { expectedChange } from '../verify/checked-numbers.js';
import { failedAnotherWay } from '../verify/failed-another-way.js';
import { findOtherData } from '../verify/other-data.js';
import type { ReplayResult } from '../verify/replay.js';
import type { ComparedCheck, RecheckedItem } from './result.js';
import type { StoredFlow } from './stored-flow.js';

/** What the repetition of a flow says of one thing: everything of an item but where it comes from. */
export type Judgement = Pick<
  RecheckedItem,
  'verdict' | 'check' | 'failedStep' | 'reason' | 'otherData' | 'title' | 'problem'
>;

type Repeated = Pick<
  ReplayResult,
  'start' | 'steps' | 'failedAt' | 'verificationPassed' | 'blockedRequests' | 'sameResult' | 'pageFaults'
>;

/** What came of a flow: whether its problem is still there, or whether it still works. */
export function judgeFlow(stored: StoredFlow, result: Repeated): Judgement {
  const { title, flow } = stored;
  if (flow.finding) return { title, problem: flow.finding.summary, ...judgeProblem(stored, result) };
  return { title, ...judgeWorking(stored, result) };
}

type Outcome = Omit<Judgement, 'title' | 'problem'>;

function judgeProblem(stored: StoredFlow, result: Repeated): Outcome {
  const outcomes = stored.problemChecks.map((position) => judgeProblemCheck(stored, result, position));
  return (
    outcomes.find(({ verdict }) => verdict === 'still-there') ??
    outcomes.find(({ verdict }) => verdict === 'cannot-tell') ??
    outcomes[0]!
  );
}

function judgeProblemCheck(stored: StoredFlow, result: Repeated, position: number): Outcome {
  const check = compared(stored, result, position);
  const { then, now } = check;
  if (!now)
    return { verdict: 'cannot-tell', check, ...stopOf(stored, result), ...differenceBehindStop(stored, result) };
  const cannotTell = (reason: string): Outcome => ({ verdict: 'cannot-tell', check, reason });
  const brokenPage = faultOfWholePage(pageOfCheck(result, position));
  if (brokenPage) return cannotTell(`The page with the check is broken now: ${brokenPage}`);
  // The change of its numbers was the expected one, which is what the check had missed.
  if (now.status === 'met' || (now.status === 'violated' && now.asChange)) return { verdict: 'gone', check };
  if (now.status === 'unknown') return cannotTell(now.detail);
  const anotherWay = failedAnotherWay(then, now);
  if (anotherWay) return cannotTell(anotherWay);
  return otherDataBehind(stored, result, check) ?? { verdict: 'still-there', check };
}

function judgeWorking(stored: StoredFlow, result: Repeated): Outcome {
  const failed = stored.checks.findIndex(({ status }, position) => {
    const now = compared(stored, result, position).now;
    return status === 'met' && now !== undefined && now.status !== 'met';
  });
  const check = failed < 0 ? undefined : compared(stored, result, failed);
  const limits =
    result.blockedRequests.length > 0 ? { verdict: 'cannot-tell' as const, reason: notSent(result) } : undefined;
  if (check) {
    if (limits) return { ...limits, check };
    if (check.now!.status === 'unknown') return { verdict: 'cannot-tell', check, reason: check.now!.detail };
    return otherDataBehind(stored, result, check) ?? { verdict: 'stopped', check };
  }
  if (result.failedAt) {
    const stop = stopOf(stored, result);
    if (limits) return { ...limits, ...stop };
    return { verdict: 'stopped', ...stop, ...differenceBehindStop(stored, result) };
  }
  if (limits) return limits;
  return result.verificationPassed
    ? { verdict: 'works' }
    : { verdict: 'stopped', reason: 'Every step could be done, but the flow did not end as it did in the walk.' };
}

function notSent(result: Repeated): string {
  return `${limitedBySafety(result as ReplayResult)} Let it through the way the walk did, with --allow-destructive or a rule in the config.`;
}

function compared({ checks }: StoredFlow, { steps }: Repeated, position: number): ComparedCheck {
  const now = steps.flatMap(({ expectation }) => expectation ?? [])[position];
  return { then: checks[position]!, ...(now ? { now } : {}) };
}

function pageOfCheck({ steps }: Repeated, position: number): StepResult {
  return steps.filter(({ expectation }) => expectation)[position]!;
}

/** On a page the server failed to make, or one that shows nothing, what should be gone is gone for the wrong reason. */
function faultOfWholePage({ snapshot, url }: StepResult): string | undefined {
  const seen = pageFaultsOf(snapshot).find(({ fault }) => fault === 'server-error' || fault === 'blank');
  return seen && describePageFault({ ...seen, url }).title;
}

function stopOf({ actions }: StoredFlow, { failedAt }: Repeated): Pick<Outcome, 'failedStep'> {
  if (!failedAt) return {};
  const target = actions[failedAt.step - 1]?.input.locator;
  return { failedStep: { ...failedAt, ...(typeof target === 'string' ? { target } : {}) } };
}

/** Why a step that could not be done says nothing about the application, if it does not. */
function differenceBehindStop(stored: StoredFlow, result: Repeated): Partial<Outcome> {
  const { failedAt } = result;
  if (!failedAt) return {};
  // A file that is not here any more is missing on the side of whoever checks.
  if (failedAt.action === 'uploadFile' && failedAt.error.startsWith('uploadFile:')) {
    return { verdict: 'cannot-tell', reason: 'The file that the walk uploaded is not here.' };
  }
  return otherDataFor(stored, result, stored.actions[failedAt.step - 1]!.input) ?? {};
}

function otherDataBehind(stored: StoredFlow, result: Repeated, check: ComparedCheck): Outcome | undefined {
  const { then, now } = check;
  // Judged by how its numbers changed, a check does not depend on where they started.
  if (now?.numbersAtFirst && expectedChange(then, then.numbersAtFirst)) return undefined;
  const { locator, expectedCount } = then;
  const value = then.value ?? (expectedCount === undefined ? undefined : String(expectedCount));
  const other = otherDataFor(stored, result, { locator, value });
  return other && { ...other, check };
}

function otherDataFor(
  { pages, actions, freshPart }: StoredFlow,
  { start, steps }: Repeated,
  failed: Record<string, unknown>,
): Outcome | undefined {
  const replayed = [start, ...steps];
  const other = findOtherData({ explored: pages, replayed, steps: actions, freshPart }, failed);
  if (!other) return undefined;
  return {
    verdict: 'cannot-tell',
    reason: 'The page already showed something else before this flow changed anything, so it may only be other data.',
    otherData: { explored: other.explored, replayed: other.replayed },
  };
}

/** Whether a faulty page is still faulty. */
export function judgePageFault(fault: PageFaultSighting, result: Repeated): Judgement {
  const { title, summary } = describePageFault(fault);
  const told = { title, problem: summary };
  if (result.pageFaults.some((sighting) => samePage(fault, sighting))) return { ...told, verdict: 'still-there' };
  const visited = [result.start, ...result.steps].some(({ url }) => samePage(fault, { ...fault, url }));
  if (visited && !result.failedAt) return { ...told, verdict: 'gone' };
  return {
    ...told,
    verdict: 'cannot-tell',
    reason: 'The flow that had come across this page did not get through now.',
  };
}
