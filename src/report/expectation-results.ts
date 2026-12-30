import { unsettledFailures } from '../agent/flow-checks.js';
import type { ExpectationStatus } from '../types.js';
import type { ReportExpectationResult, ReportFlow, ReportStep } from './contract.js';

type ExploredFlow = Pick<ReportFlow, 'steps'> &
  Partial<Pick<ReportFlow, 'id' | 'outcome' | 'problemChecks' | 'brokenExpectations'>>;

/**
 * What one flow says about an expectation, or nothing when it did not come to it. A check only looks at one thing on the
 * page, so what the agent said about the whole flow decides what the check means:
 *
 * - The problem it reported breaks the expectations it named. A check that shows the problem says nothing about the
 *   others, whichever number it was given.
 * - As long as it did not say which ones, a check that held may be the one that shows the problem.
 * - It could not tell whether the flow works, so its checks do not tell either.
 */
function verdictOf(
  { steps, outcome, problemChecks = [], brokenExpectations }: ExploredFlow,
  index: number,
): ExpectationStatus | undefined {
  if (brokenExpectations?.includes(index)) return 'violated';
  const checks = steps.flatMap(({ expectation }) =>
    expectation ? [{ expectationIndex: expectation.index, status: expectation.status }] : [],
  );
  const own = checks.filter(({ expectationIndex }) => expectationIndex === index);
  if (own.length === 0) return undefined;
  if (outcome === 'not_tested') return 'unknown';
  const failures = brokenExpectations
    ? unsettledFailures(checks).filter((number) => !problemChecks.includes(number))
    : [...unsettledFailures(checks), ...problemChecks];
  if (failures.some((number) => checks[number - 1]?.expectationIndex === index)) return 'violated';
  const mayShowProblem = outcome === 'problem' && !brokenExpectations;
  return own.some(({ status }) => status === 'met') && !mayShowProblem ? 'met' : 'unknown';
}

/** What a run established about each of its expectations. This is the only place that decides it: the report, its JSON
 * and the result of a chat all show this. */
export function expectationResults({
  expectations,
  flows,
  unrecordedSteps,
}: {
  expectations: readonly string[];
  flows: readonly ReportFlow[];
  unrecordedSteps: ReportStep[];
}): ReportExpectationResult[] {
  const explored: ExploredFlow[] = [
    ...flows.filter(({ origin }) => origin === 'discovered'),
    { steps: unrecordedSteps },
  ];
  return expectations.map((text, position) => {
    const index = position + 1;
    const verdicts = explored.map((flow) => ({ flow: flow.id, status: verdictOf(flow, index) }));
    const status =
      (['violated', 'met', 'unknown'] as const).find((candidate) =>
        verdicts.some((verdict) => verdict.status === candidate),
      ) ?? 'unchecked';
    const deciding = verdicts.filter((verdict) => verdict.status === status);
    return { index, text, status, flows: deciding.flatMap(({ flow }) => flow ?? []) };
  });
}
