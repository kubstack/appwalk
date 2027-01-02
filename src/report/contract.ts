import type { FlowOutcome } from '../agent/loop-types.js';
import type { ExpectationAssertion, ExpectationStatus } from '../types.js';
import { EXIT_CODES } from '../exit-codes.js';
import { isApplicationError } from '../evidence/application-error.js';
import type { ReportCoverage } from './coverage.js';
import { expectationResults } from './expectation-results.js';
import { unverified } from './unverified.js';

type ExecutionOutcome = 'passed' | 'findings' | 'inconclusive' | 'failed' | 'cancelled';

/** Shown for an execution the user stopped. */
const CANCELLED_OUTCOME_LABEL = 'cancelled — stopped before finishing, results are partial';

export interface OutcomeDescription {
  tone: 'success' | 'warning' | 'critical';
  label: string;
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The causes buildExecutionReport found for an inconclusive outcome, named one by one. */
function inconclusiveCauses(report: ExecutionReport): string {
  const { summary } = report;
  const causes: string[] = [];
  if (summary.suspectedFindings > 0) causes.push(`${plural(summary.suspectedFindings, 'suspected problem')} to check`);
  const repeated = report.runs.flatMap((run) => run.flows).filter((flow) => flow.repeatedWithout).length;
  if (summary.replayConfirmed === 0) causes.push('nothing replay-confirmed');
  if (repeated > 0) causes.push(`${plural(repeated, 'flow')} repeated with requests that were not sent`);
  const { notFinished, expectations } = unverified(report.runs);
  if (notFinished.length > 0) causes.push(`a part of the scope not finished in ${plural(notFinished.length, 'run')}`);
  if (expectations.length > 0) causes.push(`${plural(expectations.length, 'expectation')} not verified`);
  const exhaustedRuns = report.runs.filter((run) => run.exhausted).length;
  const coverage = [
    exhaustedRuns > 0 ? `the action budget ran out in ${plural(exhaustedRuns, 'run')}` : undefined,
    summary.safetyBlockedRequests > 0
      ? `${plural(summary.safetyBlockedRequests, 'request')} blocked by the safety policy`
      : undefined,
    summary.runtimeErrors > 0 ? plural(summary.runtimeErrors, 'runtime error') : undefined,
  ].filter((cause) => cause !== undefined);
  if (coverage.length > 0) causes.push(`coverage incomplete: ${coverage.join(', ')}`);
  else if (summary.coverageIncomplete && notFinished.length + expectations.length === 0)
    causes.push('coverage incomplete');
  return causes.length > 0 ? causes.join('; ') : 'see the issues in the report';
}

/** What an execution came to, in words, read from the exit code the report already carries so that report.html and the
 * terminal summary cannot say something other than the process exit code does. */
export function describeOutcome(report: ExecutionReport): OutcomeDescription {
  const { summary } = report;
  if (summary.cancelled) return { tone: 'warning', label: CANCELLED_OUTCOME_LABEL };
  switch (report.exitCode) {
    case EXIT_CODES.success:
      return { tone: 'success', label: 'passed — every confirmed flow verified cleanly' };
    case EXIT_CODES.findings:
      return { tone: 'warning', label: `${plural(summary.confirmedFindings, 'finding')} confirmed` };
    case EXIT_CODES.executionError:
      return {
        tone: 'critical',
        label:
          summary.errors > 0
            ? 'failed — an execution error stopped one or more runs'
            : 'failed — an error in the evidence or the generated tests, see the issues',
      };
    default: {
      if (summary.evidenceWarnings === 0)
        return { tone: 'warning', label: `inconclusive — ${inconclusiveCauses(report)}` };
      const found = summary.confirmedFindings > 0 ? `; ${plural(summary.confirmedFindings, 'finding')} confirmed` : '';
      return {
        tone: 'warning',
        label: `inconclusive — ${plural(summary.evidenceWarnings, 'issue')} with the evidence or the generated tests${found}`,
      };
    }
  }
}

export const REPORT_EXIT_CODES = {
  passed: EXIT_CODES.success,
  findings: EXIT_CODES.findings,
  failed: EXIT_CODES.executionError,
  inconclusive: EXIT_CODES.inconclusive,
  cancelled: EXIT_CODES.interrupted,
} as const satisfies Record<ExecutionOutcome, number>;

/** `confirmed`: replay reproduced the evidence for a problem the agent reported, or came across the same faulty page as
 * the persona. `suspected`: the agent reported a problem that Appwalk could not settle, even if replay reached the same
 * result; a person has to check it. */
export interface ReportFinding {
  id: string;
  runId: string;
  runName: string;
  flowIndex: number;
  status: 'confirmed' | 'suspected';
  /** Set for a faulty page. The problem of a flow goes by the title of the flow. */
  title?: string;
  summary: string;
  failure?: string;
}

/** The page that shows a problem, as a picture taken while the persona explored. */
export interface ReportPicture {
  /** The file, relative to the report. */
  path: string;
  /** The step that left the page, by its number among the steps of the flow; 0 is the page the flow started on. */
  step: number;
  /** Set when that step is a failed check that shows the problem. */
  failedCheck?: boolean;
}

/** What is wrong with a page whatever the application is for, told on a flow that came across it. */
export interface ReportPageFault {
  title: string;
  summary: string;
  /** Set when screenshots were on. */
  picture?: ReportPicture;
  /** Set when the page crashed or froze, so the flow ended there and has nothing else to confirm. */
  endsFlow?: true;
}

export interface ReportStep {
  number: number;
  action: string;
  target?: string;
  value?: string;
  /** The outcome of a `verifyExpectation` step. */
  expectation?: ReportStepExpectation;
  /** What the dialogs of the browser said after the step. */
  dialogs?: string[];
  error?: string;
  errorLabel?: string;
  safetyBlocked?: number;
  /** The requests behind `safetyBlocked` ("POST" and the address), each once. */
  notSent?: string[];
}

export interface ReportStepExpectation {
  /** 1-based position of the expectation in the run's `expectations`. */
  index: number;
  status: ExpectationStatus;
  /** What kind of thing the check looked at; the step has the element and the value. */
  assertion: ExpectationAssertion;
  /** The number of elements a `count` check asked for. */
  expectedCount?: number;
  detail: string;
  /** Set when the element was gone at the check but visible earlier in the flow: the number of actions done by then. */
  shownAfter?: number;
}

/** What the run's checks established about one expectation, across its discovered flows. */
export interface ReportExpectationResult {
  index: number;
  text: string;
  /** `violated` when a flow showed that it does not hold, else `met` when one showed that it does, else `unknown`;
   * `unchecked` when no flow came to it (see `expectationResults`). */
  status: ExpectationStatus | 'unchecked';
  /** Ids of the flows that decided the status. */
  flows: string[];
}

export interface ReportFlow {
  id: string;
  title: string;
  summary: string;
  origin: 'discovered' | 'derived';
  /** Set for a derived response scenario so reports can place it under its baseline flow. */
  parentFlowId?: string;
  /** Set when discovery found another baseline flow with the same normalized journey shape. */
  similarTo?: string;
  discoveryVerified: boolean;
  replayConfirmed: boolean;
  runtimeIssues: ReportRuntimeError[];
  steps: ReportStep[];
  /** What the persona said about the application when it completed the flow. Not set for a derived flow. */
  outcome?: FlowOutcome;
  /** With the outcome `problem`: the failed checks that show it, by their number among the checks of the flow. Not set
   * when the persona did not say. */
  problemChecks?: number[];
  /** With the outcome `problem`: the expectations it breaks, by their number in the run's `expectations`. Not set when
   * the persona did not say. */
  brokenExpectations?: number[];
  replayFailure?: {
    reason: string;
    cause?: 'action' | 'authentication' | 'loading' | 'request' | 'safety' | 'expectation' | 'verification';
    step?: number;
    action?: string;
    error?: string;
    lastUrl: string;
    lastSnapshot: string;
    /** What the safety policy did not send in the replay ("POST" and the address), each once. */
    notSent?: string[];
    /** Set when the application probably still held what exploring, or an earlier replay, had changed: where the
     * replay first came across it (0 is the page the flow starts on, n the one after its step n) and what the page
     * said while exploring and in the replay. */
    changedData?: { afterStep: number; url: string; texts: Array<{ explored: string; replayed: string }> };
  };
  /** Set when the replay came to the same result, but the safety policy did not send these requests ("POST" and the
   * address) in it. That keeps the flow from being confirmed, because only the application's owner knows whether
   * anything depends on them; `safety.ignoreBlocked` says that nothing does. */
  repeatedWithout?: string[];
  /** Set when the persona called the flow fine although its rapid repetition sent these writes several times ("POST", the
   * address and how often) and no check shows whether that is right. Such a flow is not confirmed. */
  uncheckedRepeats?: string[];
  /** The problem the persona reported. */
  finding?: {
    status: 'confirmed' | 'suspected';
    summary: string;
    failure?: string;
    /** Set when screenshots were on. */
    picture?: ReportPicture;
  };
  /** The confirmed faulty pages that are told on this flow. Other flows may have come across them too. */
  pageFaults?: ReportPageFault[];
  /** Set when a test was generated from the flow. */
  test?: ReportFlowTest;
  /** Why a flow that replay repeated, or one with a confirmed problem, has no test although tests were written. */
  noTest?: string;
}

export interface ReportResponseVariantAudit {
  flowIndex: number;
  enabled: boolean;
  fixturesFound: number;
  fixtures: Array<{ method: string; url: string; bytes: number }>;
  planningStatus: 'not_enabled' | 'not_run' | 'completed' | 'incomplete' | 'failed';
  plannerCandidates: number;
  plannerRejected: number;
  plannerRejectionReasons: string[];
  plannerReason?: string;
  proposed: number;
  confirmed: number;
  confirmedScenarios: string[];
  skipped: Array<{ name: string; reason: string }>;
  /** Every scenario that was tried, in order, with what it changed in the captured response. */
  scenarios: ReportResponseScenario[];
}

/** One response variant of a flow: the captured response it patched and what the page had to show for it. */
export interface ReportResponseScenario {
  name: string;
  status: 'confirmed' | 'not_confirmed';
  /** Why it was not confirmed. */
  reason?: string;
  method?: string;
  url: string;
  changes: Array<{ path: string; from?: unknown; to: unknown }>;
  expectation: { assertion: ExpectationAssertion; locator?: string; value?: string };
  /** The derived flow it became, when it was confirmed. */
  flowId?: string;
}

/** The Playwright test generated from a flow. */
export interface ReportFlowTest {
  title: string;
  code: string;
  /** It is a `test.fixme`: it uses a value that had to be redacted and has to be filled in first. */
  skipped: boolean;
  /** What it should do as long as the application stays as it is: a test of a problem fails until that is fixed. Appwalk
   * does not run the test. */
  expected: 'pass' | 'fail';
}

export interface ReportIssue {
  /** Where the problem arose: a record of the evidence log, or the generation of the test suite. */
  source: 'evidence' | 'generation';
  /** An `error` fails the execution; a `warning` leaves it inconclusive. */
  severity: 'warning' | 'error';
  /** The evidence line, for an issue in the evidence log. */
  line?: number;
  message: string;
}

export interface ReportRuntimeError {
  phase: 'exploration' | 'replay';
  kind: 'console_error' | 'page_error' | 'request_failed' | 'http_error' | 'page_crash';
  message: string;
  flowIndex?: number;
  method?: string;
  url?: string;
  status?: number;
  occurrences: number;
  safetyRelated?: boolean;
  lifecycle?: boolean;
  simulated?: boolean;
}

export interface ReportSafety {
  blockedRequests: number;
  explorationBlocked: number;
  replayBlocked: number;
  byMethod: Record<string, number>;
  samples: Array<{
    phase: 'exploration' | 'replay';
    method: string;
    url: string;
  }>;
  safetyRelatedRuntimeErrors: number;
  /**
   * Requests that reached a URL a block rule covers, by way of a redirect. The browser applies the rules only to the
   * first URL of a redirect chain, so these were not prevented, only seen; they are not part of `blockedRequests`.
   */
  redirectedPastRules: number;
  redirectSamples: Array<{
    phase: 'exploration' | 'replay';
    method: string;
    url: string;
  }>;
  /** The other sites pages wanted to load from but `safety.loadOnlyFrom` does not name, each with what was left out. A
   * page without its styles or scripts may look or behave differently. */
  leftOutSites?: string[];
  /** Set when almost every action needed this one request ("POST" and the address) and the policy stopped it: the
   * application seems to send reading and writing alike to one address, so no rule can tell them apart. */
  sharedAddress?: string;
}

/** The browser was gone in the middle of a flow, for a reason outside the application as far as anyone can tell, and the
 * run went on in a new one. A flow being explored was cut short there; a replay began anew. */
export interface ReportBrowserLoss {
  phase: 'exploration' | 'replay';
  /** 1-based, like the flow of a runtime error. */
  flowIndex: number;
}

/** What the reader of a report has to know about lost browsers, in sentences. */
export function describeBrowserLoss({ phase, flowIndex }: ReportBrowserLoss): string {
  const what =
    phase === 'exploration'
      ? `while flow ${flowIndex} was explored, so that flow was cut short, and the next one started in a new browser`
      : `while flow ${flowIndex} was repeated, so Appwalk went on in a new browser`;
  return `The browser was gone ${what}. That can come from the computer, such as too little memory, so it is not counted as a problem of the application.`;
}

export type ReportStopReason =
  'completed' | 'agent_stopped' | 'budget_exhausted' | 'no_progress' | 'error' | 'cancelled';

export interface ReportRun {
  id: string;
  name: string;
  persona?: string;
  personaIntent?: 'journey' | 'challenge';
  /** The persona's full name, such as "Freddie, the Form Breaker". */
  personaTitle?: string;
  /** What the persona does, for the reader of the report. */
  personaSummary?: string;
  /** The kind of problem the persona looks for, such as "Input". */
  personaGroup?: string;
  maxSteps: number;
  scope?: string;
  expectations: string[];
  expectationResults: ReportExpectationResult[];
  flowsFound: number;
  replayConfirmed: number;
  generatedTests: number;
  exhausted: boolean;
  stopReason: ReportStopReason;
  /** What the persona says of the part of the scope that it did not finish. */
  notFinished?: string;
  safety: ReportSafety;
  runtimeErrors: ReportRuntimeError[];
  flows: ReportFlow[];
  /** What was done after the last completed flow. Nobody said what came of it, so it was not replayed. */
  unrecordedSteps: ReportStep[];
  findings: ReportFinding[];
  responseVariants: ReportResponseVariantAudit[];
  browserLosses?: ReportBrowserLoss[];
  error?: string;
}

export interface ExecutionReport {
  schemaVersion: 1;
  executionId: string;
  command: 'explore' | 'run';
  url: string;
  startedAt: string;
  completedAt: string;
  exitCode: number;
  intent: {
    scope?: string;
    expectations: string[];
  };
  summary: {
    runs: number;
    flowsFound: number;
    /** Every discovered flow that replay confirmed, those with a suspected problem included. */
    replayConfirmed: number;
    generatedTests: number;
    confirmedFindings: number;
    suspectedFindings: number;
    /** Every flow a person should look at: one with a suspected problem, replay-confirmed or not, and one that is
     * neither replay-confirmed nor a confirmed finding (it did not verify, the replay could not reproduce it, or the
     * evidence was insufficient). */
    needsReview: number;
    errors: number;
    evidenceWarnings: number;
    coverageIncomplete: boolean;
    /** The execution was stopped by the user (Ctrl+C or SIGTERM) before it finished; the results are partial. */
    cancelled: boolean;
    safetyBlockedRequests: number;
    /** Requests that reached a blocked URL through a redirect: not prevented, only reported. */
    redirectedPastRules: number;
    runtimeErrors: number;
  };
  issues: ReportIssue[];
  runs: ReportRun[];
  findings: ReportFinding[];
  coverage: ReportCoverage;
  artifacts: {
    reportJson: string;
    reportHtml: string;
    discovery: string;
    evidence: string;
    /** The files with the tests, by what their tests should do (see `ReportFlowTest.expected`). */
    tests?: Partial<Record<ReportFlowTest['expected'], string>>;
    fixtures?: string;
  };
}

export interface ExecutionReportInput {
  executionId: string;
  command: 'explore' | 'run';
  url: string;
  startedAt: string;
  completedAt: string;
  scope?: string;
  expectations: string[];
  generatedTests: number;
  artifacts: ExecutionReport['artifacts'];
  coverage: ReportCoverage;
  issues?: ReportIssue[];
  /** The signal that cancelled the execution, which decides the exit code (130 for SIGINT, 143 for SIGTERM). */
  cancelledBy?: 'SIGINT' | 'SIGTERM';
  runs: Array<{
    id: string;
    name: string;
    persona?: string;
    personaIntent?: 'journey' | 'challenge';
    /** The persona's full name, such as "Freddie, the Form Breaker". */
    personaTitle?: string;
    /** What the persona does, for the reader of the report. */
    personaSummary?: string;
    /** The kind of problem the persona looks for, such as "Input". */
    personaGroup?: string;
    maxSteps: number;
    scope?: string;
    expectations: string[];
    flowsFound: number;
    replayConfirmed: number;
    generatedTests: number;
    exhausted: boolean;
    stopReason: ReportStopReason;
    notFinished?: string;
    safety: ReportSafety;
    runtimeErrors: ReportRuntimeError[];
    flows: ReportFlow[];
    unrecordedSteps: ReportStep[];
    findings: Array<Omit<ReportFinding, 'id' | 'runId' | 'runName'>>;
    responseVariants: ReportResponseVariantAudit[];
    browserLosses?: ReportBrowserLoss[];
    error?: string;
  }>;
}

export function buildExecutionReport(input: ExecutionReportInput): ExecutionReport {
  let nextFindingId = 1;
  const runs = input.runs.map((run): ReportRun => {
    const findings = run.findings.map((finding) => ({
      ...finding,
      id: `finding-${nextFindingId++}`,
      runId: run.id,
      runName: run.name,
    }));
    return {
      id: run.id,
      name: run.name,
      persona: run.persona,
      personaIntent: run.personaIntent,
      personaTitle: run.personaTitle,
      personaSummary: run.personaSummary,
      personaGroup: run.personaGroup,
      maxSteps: run.maxSteps,
      scope: run.scope,
      expectations: run.expectations,
      expectationResults: expectationResults(run),
      flowsFound: run.flowsFound,
      replayConfirmed: run.replayConfirmed,
      generatedTests: run.generatedTests,
      exhausted: run.exhausted,
      stopReason: run.stopReason,
      ...(run.notFinished === undefined ? {} : { notFinished: run.notFinished }),
      safety: run.safety,
      runtimeErrors: run.runtimeErrors,
      flows: run.flows,
      unrecordedSteps: run.unrecordedSteps,
      findings,
      responseVariants: run.responseVariants,
      ...(run.browserLosses?.length ? { browserLosses: run.browserLosses } : {}),
      error: run.error,
    };
  });
  const findings = runs.flatMap((run) => run.findings);
  const confirmedFindings = findings.filter((finding) => finding.status === 'confirmed').length;
  const suspectedFindings = findings.filter((finding) => finding.status === 'suspected').length;
  const needsReview = runs.reduce(
    (total, run) =>
      total +
      run.flows.filter(({ finding, pageFaults, replayConfirmed }) =>
        finding ? finding.status === 'suspected' : !pageFaults && !replayConfirmed,
      ).length,
    0,
  );
  const errors = runs.filter((run) => Boolean(run.error)).length;
  const safetyBlockedRequests = runs.reduce((total, run) => total + run.safety.blockedRequests, 0);
  const redirectedPastRules = runs.reduce((total, run) => total + run.safety.redirectedPastRules, 0);
  const runtimeErrors = runs.reduce(
    (total, run) =>
      total + run.runtimeErrors.filter(isApplicationError).reduce((count, error) => count + error.occurrences, 0),
    0,
  );
  const { notFinished, expectations: openExpectations } = unverified(runs);
  const coverageIncomplete =
    notFinished.length + openExpectations.length > 0 ||
    runs.some(
      (run) =>
        run.exhausted ||
        run.stopReason === 'cancelled' ||
        Boolean(run.error) ||
        run.browserLosses?.some(({ phase }) => phase === 'exploration') ||
        run.safety.blockedRequests > 0 ||
        run.runtimeErrors.some(isApplicationError),
    );
  const flowsFound = runs.reduce((total, run) => total + run.flowsFound, 0);
  const replayConfirmed = runs.reduce((total, run) => total + run.replayConfirmed, 0);
  const cancelled = runs.some((run) => run.stopReason === 'cancelled');
  const outcome: ExecutionOutcome = cancelled
    ? 'cancelled'
    : errors > 0 || (input.issues ?? []).some((issue) => issue.severity === 'error')
      ? 'failed'
      : (input.issues?.length ?? 0) > 0
        ? 'inconclusive'
        : confirmedFindings > 0
          ? 'findings'
          : suspectedFindings > 0 || replayConfirmed === 0 || coverageIncomplete
            ? 'inconclusive'
            : 'passed';

  return {
    schemaVersion: 1,
    executionId: input.executionId,
    command: input.command,
    url: input.url,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    exitCode:
      outcome === 'cancelled' && input.cancelledBy === 'SIGTERM' ? EXIT_CODES.terminated : REPORT_EXIT_CODES[outcome],
    intent: { scope: input.scope, expectations: input.expectations },
    summary: {
      runs: runs.length,
      flowsFound,
      replayConfirmed,
      generatedTests: input.generatedTests,
      confirmedFindings,
      suspectedFindings,
      needsReview,
      errors,
      evidenceWarnings: input.issues?.length ?? 0,
      coverageIncomplete,
      cancelled,
      safetyBlockedRequests,
      redirectedPastRules,
      runtimeErrors,
    },
    issues: input.issues ?? [],
    runs,
    findings,
    coverage: input.coverage,
    artifacts: input.artifacts,
  };
}
