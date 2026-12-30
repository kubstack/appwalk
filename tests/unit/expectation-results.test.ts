import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReportFlow } from '../../src/report/contract.js';
import { expectationResults } from '../../src/report/expectation-results.js';
import type { ExpectationStatus } from '../../src/types.js';

type Check = [index: number, status: ExpectationStatus];

const stepsOf = (checks: Check[]) =>
  checks.map(([index, status], position) => ({
    number: position + 1,
    action: 'Verify expectation',
    expectation: { index, status, assertion: 'visible' as const, detail: '' },
  }));

const flowOf = (checks: Check[], said: Partial<ReportFlow> = {}): ReportFlow => ({
  id: 'flow',
  title: 'Flow',
  summary: '',
  origin: 'discovered',
  discoveryVerified: true,
  replayConfirmed: true,
  runtimeIssues: [],
  outcome: 'as_expected',
  steps: stepsOf(checks),
  ...said,
});

const statusesOf = (...flows: ReportFlow[]) =>
  expectationResults({ expectations: ['Totals agree', 'Refused clearly'], flows, unrecordedSteps: [] }).map(
    ({ status }) => status,
  );

test('a problem breaks the expectations the agent named, whatever number its check has', () => {
  const problem: Partial<ReportFlow> = { outcome: 'problem', problemChecks: [2] };
  const checks: Check[] = [
    [1, 'met'],
    [1, 'violated'],
  ];
  assert.deepEqual(statusesOf(flowOf(checks, { ...problem, brokenExpectations: [] })), ['met', 'unchecked']);
  assert.deepEqual(statusesOf(flowOf(checks, { ...problem, brokenExpectations: [1] })), ['violated', 'unchecked']);
  assert.deepEqual(
    statusesOf(flowOf([[2, 'met']], { ...problem, problemChecks: [], brokenExpectations: [2] })),
    ['unchecked', 'violated'],
    'a check of a general error held, but the refusal was not clear',
  );
  assert.deepEqual(
    statusesOf(flowOf([[1, 'violated']], { outcome: 'problem', problemChecks: [1], brokenExpectations: [] })),
    ['unknown', 'unchecked'],
    'nothing shows whether an expectation holds that only the problem was checked under',
  );
  assert.deepEqual(
    statusesOf(
      flowOf([[1, 'met']]),
      flowOf(
        [
          [1, 'violated'],
          [2, 'violated'],
        ],
        { outcome: 'problem', problemChecks: [2], brokenExpectations: [2] },
      ),
    ),
    ['violated', 'violated'],
    'a failed check that nothing explains still counts',
  );
});

test('as long as the agent did not say what its problem breaks, its checks do not say that an expectation holds', () => {
  const unanswered: Partial<ReportFlow> = { outcome: 'problem', problemChecks: [] };
  assert.deepEqual(statusesOf(flowOf([[1, 'met']], unanswered)), ['unknown', 'unchecked']);
  assert.deepEqual(statusesOf(flowOf([[1, 'met']], unanswered), flowOf([[1, 'met']])), ['met', 'unchecked']);
  const shownLater: Check[] = [
    [1, 'violated'],
    [1, 'met'],
  ];
  assert.deepEqual(
    statusesOf(flowOf(shownLater, { outcome: 'problem', problemChecks: [1] })),
    ['violated', 'unchecked'],
    'what shows up only later is a problem when the agent says so',
  );
});

test('a failed check counts unless a later one of the same expectation held', () => {
  const lookedAgain: Check[] = [
    [1, 'violated'],
    [2, 'violated'],
    [1, 'met'],
  ];
  assert.deepEqual(statusesOf(flowOf(lookedAgain)), ['met', 'violated']);
  assert.deepEqual(statusesOf(flowOf([...lookedAgain, [1, 'violated']])), ['violated', 'violated']);
  assert.deepEqual(
    expectationResults({ expectations: ['Totals agree'], flows: [], unrecordedSteps: stepsOf([[1, 'met']]) }),
    [{ index: 1, text: 'Totals agree', status: 'met', flows: [] }],
  );
});

test('a flow in which the agent could not tell whether it works decides no expectation', () => {
  const untold = flowOf([[1, 'met']], { outcome: 'not_tested' });
  assert.deepEqual(statusesOf(untold), ['unknown', 'unchecked']);
  assert.deepEqual(statusesOf(untold, flowOf([[1, 'met']])), ['met', 'unchecked']);
});
