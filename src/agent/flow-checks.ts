import type { ExpectationObservation } from '../types.js';

/** What a step of a flow has to tell about its check: a step of the history and an evidence entry both do. */
interface CheckingStep {
  toolCall?: { name: string };
  error?: string;
  result?: { expectation?: Pick<ExpectationObservation, 'status'> };
}

/**
 * The steps of a flow that checked something, in order. A check is named by its number among them, counted from 1: to
 * the agent, in the manifest and for the generated test. The number holds in a replay too, which repeats every check.
 */
export function checksOf<Step extends CheckingStep>(steps: readonly Step[]): Step[] {
  return steps.filter(
    ({ toolCall, error, result }) => toolCall?.name === 'verifyExpectation' && !error && result?.expectation,
  );
}

/** The numbers of the checks that did not hold. */
export function failedChecks(steps: readonly CheckingStep[]): number[] {
  return checksOf(steps).flatMap(({ result }, index) =>
    result!.expectation!.status === 'violated' ? [index + 1] : [],
  );
}

/**
 * The numbers of the failed checks that a later check of the same expectation did not settle by holding. The agent looks
 * again when it looked in the wrong place the first time. `checks` are the outcomes of `checksOf`, in the same order.
 */
export function unsettledFailures(
  checks: ReadonlyArray<Pick<ExpectationObservation, 'expectationIndex' | 'status'>>,
): number[] {
  return checks.flatMap(({ expectationIndex, status }, index) =>
    status === 'violated' &&
    !checks.slice(index + 1).some((later) => later.expectationIndex === expectationIndex && later.status === 'met')
      ? [index + 1]
      : [],
  );
}

/**
 * The failed checks that show the problem a flow reports. A check also fails when the agent looked in the wrong place,
 * so it says which ones it means; where it did not say (`named` is undefined), each of them may be meant.
 */
export function checksOfProblem<Step extends CheckingStep>(
  steps: readonly Step[],
  named: readonly number[] | undefined,
): Step[] {
  const checks = checksOf(steps);
  return (named ?? failedChecks(steps)).flatMap((number) => {
    const check = checks[number - 1];
    return check?.result?.expectation?.status === 'violated' ? [check] : [];
  });
}
