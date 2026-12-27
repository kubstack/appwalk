import { pageContent } from '../agent/page-content.js';
import { isApplicationError } from '../evidence/application-error.js';
import type { ExecutionReport, ReportFinding, ReportFlow, ReportRun, ReportStep } from '../report/contract.js';

const SHOWN_ERRORS = 5;

const TELLING_THE_USER = `The walk is over. Tell the user in their own language and in plain words, without field names or locators:
- First the problems. Say what is wrong, why it matters to someone using the site, and how to repeat it. Keep the confirmed ones apart from the ones to check: the first showed again when Appwalk repeated them by itself, the second are what you saw but Appwalk could not confirm, each with the reason, and may not be bugs.
- Then in a sentence or two what was tried and works, and what stayed untested.
- Give the link to the report. Do not list tests unless they ask, or you are working in their code.`;

/** The generated tests, with a warning about the ones that would hold on to a problem. */
export function describeTests(
  report: ExecutionReport,
  files: ReadonlyArray<{ name: string; content: string }>,
): string {
  const flows = report.runs.flatMap((run) => run.flows);
  const withProblem = flows.filter((flow) => flow.test && flow.finding).map((flow) => `"${flow.test!.title}"`);
  return [
    ...(withProblem.length > 0
      ? [
          `A problem was seen where these tests go: ${withProblem.join(', ')}. They hold the site to how it behaved then, so say so and correct them before they are kept.`,
        ]
      : []),
    ...files.map(({ name, content }) => `File ${name}:\n\n${content}`),
  ].join('\n\n');
}

/** What a walk came to, with the problems first: the host tells its user from this, and answers what they ask next. */
export function describeResult(report: ExecutionReport, reportUrl: string): string {
  const of = (status: ReportFinding['status']) => report.findings.filter((finding) => finding.status === status);
  const problems = (findings: ReportFinding[]) =>
    findings.map((finding, index) => describeProblem(report, finding, index + 1)).join('\n') || 'None.';
  const sections: Array<[title: string, body: string]> = [
    ['Confirmed problems', problems(of('confirmed'))],
    ['Problems to check by hand', problems(of('suspected'))],
    ['What the user wanted verified', report.runs.flatMap(describeExpectations).join('\n')],
    ['What was tried', report.runs.map(describeRun).join('\n')],
    ['Errors the application reported by itself', describeErrors(report)],
    ['Limits of this walk', describeLimits(report).join('\n')],
  ];
  const tests = report.summary.generatedTests;
  return [
    TELLING_THE_USER,
    `Report: ${reportUrl}`,
    ...sections.filter(([, body]) => body !== '').map(([title, body]) => `## ${title}\n${body}`),
    ...(tests > 0 ? [`${tests} Playwright test(s) of what was confirmed are ready; get_tests returns them.`] : []),
  ].join('\n\n');
}

function describeProblem(report: ExecutionReport, finding: ReportFinding, number: number): string {
  const run = report.runs.find(({ id }) => id === finding.runId)!;
  const flow = run.flows.filter(({ origin }) => origin === 'discovered')[finding.flowIndex];
  return [
    `${number}. ${finding.summary}`,
    `   Found by: ${run.personaTitle ?? run.name}`,
    `   To repeat it, start at ${report.url}`,
    ...(flow ? repeatableSteps(flow) : []),
    ...(finding.status === 'suspected' ? [`   ${whyUnconfirmed(finding, flow)}`] : []),
  ].join('\n');
}

function whyUnconfirmed({ failure }: ReportFinding, flow: ReportFlow | undefined): string {
  if (flow?.replayConfirmed) {
    return 'It happened again when Appwalk repeated it. Whether it is a mistake is for the user to judge.';
  }
  return `It was not confirmed: ${failure ? pageContent(failure) : 'the reason is not known.'}`;
}

function repeatableSteps(flow: ReportFlow): string[] {
  return flow.steps.filter((step) => !step.error).map((step, index) => `   ${index + 1}) ${describeStep(step)}`);
}

function describeStep({ action, target, value, expectation }: ReportStep): string {
  const detail = value === undefined ? undefined : JSON.stringify(value);
  if (expectation) {
    const looked = ['Look at', target ?? 'the address', detail && `for ${detail}`].filter(Boolean).join(' ');
    return `${looked} (${expectation.status === 'met' ? 'it was so' : 'it was not so'}: ${expectation.detail})`;
  }
  return [action, target, detail && `with ${detail}`].filter(Boolean).join(' ');
}

function describeExpectations(run: ReportRun): string[] {
  const words = {
    met: 'holds',
    violated: 'does not hold',
    unknown: 'could not be decided',
    unchecked: 'was not reached',
  } as const;
  return run.expectationResults.map(({ text, status }) => `- ${text}: ${words[status]} (${run.name})`);
}

function describeRun(run: ReportRun): string {
  const flows = run.flows.filter(({ origin }) => origin === 'discovered');
  const tried = flows.map((flow) => `  - ${flow.title}: ${flowOutcome(flow)}`);
  return [`- ${run.personaTitle ?? run.name}${flows.length === 0 ? ': completed nothing' : ''}`, ...tried].join('\n');
}

function flowOutcome(flow: ReportFlow): string {
  if (flow.finding) return flow.finding.status === 'confirmed' ? 'a confirmed problem' : 'a problem to check';
  if (flow.replayConfirmed) return 'works, and worked again when repeated';
  return flow.replayFailure ? 'seemed to work, but could not be repeated' : 'its outcome could not be verified';
}

function describeErrors({ runs }: ExecutionReport): string {
  const messages = runs
    .flatMap(({ runtimeErrors }) => runtimeErrors)
    .filter((error) => isApplicationError(error) && !error.simulated)
    .map(({ message, method, url, status }) => [method, url, status, message].filter(Boolean).join(' '));
  const distinct = [...new Set(messages)];
  if (distinct.length === 0) return '';
  const more = distinct.length > SHOWN_ERRORS ? `\n${distinct.length - SHOWN_ERRORS} more are in the report.` : '';
  return `${pageContent(distinct.slice(0, SHOWN_ERRORS).join('\n'))}${more}`;
}

function describeLimits({ summary, runs, issues }: ExecutionReport): string[] {
  const exhausted = runs.filter((run) => run.exhausted).map(({ name }) => name);
  return [
    ...(summary.cancelled ? ['- It was stopped before the end, so the results are partial.'] : []),
    ...(exhausted.length > 0
      ? [`- The actions ran out before the last thing was finished: ${exhausted.join(', ')}.`]
      : []),
    ...(summary.safetyBlockedRequests > 0
      ? [
          `- ${summary.safetyBlockedRequests} request(s) that would have sent data to the site were stopped, so what follows them is untested.`,
        ]
      : []),
    ...(summary.redirectedPastRules > 0
      ? [`- ${summary.redirectedPastRules} request(s) reached a forbidden address through a redirect. Tell the user.`]
      : []),
    ...runs.flatMap((run) => (run.error ? [`- ${run.name} failed: ${pageContent(run.error)}`] : [])),
    ...issues.map(({ message }) => `- ${message}`),
  ];
}
