import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { formatTestTitle } from '../codegen/test-title.js';
import {
  buildExecutionReport,
  type ExecutionReport,
  type ReportFlow,
  type ReportFlowTest,
  type ReportIssue,
  type ReportStep,
} from '../report/contract.js';
import { renderHtmlReport } from '../report/html-report.js';
import { buildCoverage } from '../report/coverage.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { actionLabel } from '../agent/steps.js';
import { personaGroupOf, PERSONAS } from '../agent/personas.js';
import { pageFaultFindings, type RunPageFaults } from './page-fault-findings.js';
import { ReportPictures } from './report-pictures.js';
import { runOutcome, type ExplorationBatch, type ExplorationRun } from './orchestrate.js';

/** What a check is about when it names no element and does not look at the page. */
const CHECK_TARGETS: Record<string, string> = {
  dialogSaid: 'browser dialog',
  fileContains: 'downloaded file',
  fileLacks: 'downloaded file',
};

function reportStepValue(entry: EvidenceEntry, redactor: ExplorationBatch['redactor']): string | undefined {
  const input = redactor.redact(entry.toolCall?.input ?? {}) as Record<string, unknown>;
  const answer = input.behavior === 'dismiss' ? 'Cancel' : (input.text ?? 'OK');
  const value = entry.toolCall?.name === 'handleDialog' ? answer : (input.value ?? input.key ?? input.mode);
  if (value === undefined) return undefined;
  return String(value);
}

function reportSteps(
  entries: EvidenceEntry[],
  errorLabel: string,
  redactor: ExplorationBatch['redactor'],
): ReportStep[] {
  return entries
    .filter((entry) => entry.toolCall && entry.toolCall.name !== 'flowComplete')
    .map((entry, index) => {
      const input = entry.toolCall!.input;
      const target =
        typeof input.locator === 'string'
          ? input.locator
          : typeof input.source === 'string' && typeof input.target === 'string'
            ? `${input.source} -> ${input.target}`
            : typeof input.url === 'string'
              ? input.url
              : CHECK_TARGETS[String(input.assertion)];
      return {
        number: index + 1,
        action: actionLabel(entry.toolCall!.name),
        target,
        value: reportStepValue(entry, redactor),
        error: entry.error,
        errorLabel: entry.error ? errorLabel : undefined,
        safetyBlocked: entry.safetyBlocked,
        notSent: entry.notSent,
        ...(entry.result?.dialogs ? { dialogs: entry.result.dialogs.map(({ message }) => message) } : {}),
        ...(entry.result?.expectation
          ? {
              expectation: {
                index: entry.result.expectation.expectationIndex,
                status: entry.result.expectation.status,
                assertion: entry.result.expectation.assertion,
                expectedCount: entry.result.expectation.expectedCount,
                detail: entry.result.expectation.detail,
                shownAfter: entry.result.expectation.shownAfter,
              },
            }
          : {}),
      };
    });
}

/** The steps of the flow the exploration ended in, if that flow was not completed. */
function unrecordedSteps(run: ExplorationRun, redactor: ExplorationBatch['redactor']): ReportStep[] {
  const completed = run.discovery?.flows.length ?? 0;
  const entries = run.allEntries.filter((entry) => entry.scenarioId === undefined && entry.flowIndex >= completed);
  return reportSteps(entries, 'Exploration action failed', redactor);
}

/** Two flow titles that differ only in numbers, case or punctuation (and in the filler words) share a key. Any
 * language: the letters of the title are kept, not just a-z. */
export function flowSimilarityKey(title: string): string {
  return title
    .toLocaleLowerCase()
    .replace(/\b(?:flow|journey|scenario|order|request|session)\b/g, '')
    .replace(/[0-9]+/g, '#')
    .replace(/[^\p{L}#]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `testOf` gives the generated test of one of the run's confirmed flows, by its position among them. */
function reportFlowsForRun(
  run: ExplorationRun,
  redactor: ExplorationBatch['redactor'],
  testOf: (confirmedIndex: number) => ReportFlowTest | undefined,
  pageFaults: RunPageFaults['byFlow'],
  pictures: ReportPictures,
): ReportFlow[] {
  const discovered = (run.discovery?.flows ?? []).map((flow, index): ReportFlow => {
    const entries = run.allEntries.filter((entry) => entry.flowIndex === index && entry.scenarioId === undefined);
    const finding = run.findings.find((candidate) => candidate.flowIndex === index);
    const runtimeIssues = run.runtimeErrors.filter(
      (error) => error.phase === 'replay' && error.flowIndex === index + 1 && !error.lifecycle,
    );
    const id = `${run.runId}-flow-${index + 1}`;
    return {
      id,
      title: flow.title ?? formatTestTitle(flow.finalText || `Flow ${index + 1}`),
      summary: flow.finalText || 'No flow summary provided.',
      origin: 'discovered',
      discoveryVerified: flow.verified,
      replayConfirmed: run.replayConfirmedIds.includes(index + 1),
      runtimeIssues,
      steps: reportSteps(entries, 'Exploration action failed', redactor),
      outcome: flow.outcome,
      problemChecks: flow.problemChecks,
      brokenExpectations: flow.brokenExpectations,
      replayFailure: run.replayFailures[index],
      repeatedWithout: run.repeatedWithout[index],
      uncheckedRepeats: flow.uncheckedRepeats ?? run.uncheckedRepeats[index],
      finding: finding && { ...finding, picture: pictures.add(id, flow.problemPicture) },
      pageFaults: pageFaults.get(index)?.map((fault) => ({ ...fault, picture: pictures.add(id, fault.picture) })),
      test: testOf(run.confirmedFlows.findIndex((base) => base.origin !== 'derived' && base.sourceFlowIndex === index)),
    };
  });
  const derived = run.confirmedFlows
    .filter((flow) => flow.origin === 'derived')
    .map((flow, index): ReportFlow => ({
      id: flow.scenarioId ?? `${run.runId}-derived-${index + 1}`,
      ...(flow.sourceFlowIndex !== undefined ? { parentFlowId: `${run.runId}-flow-${flow.sourceFlowIndex + 1}` } : {}),
      title: flow.title ?? formatTestTitle(flow.name),
      summary: flow.name,
      origin: 'derived',
      discoveryVerified: true,
      replayConfirmed: true,
      runtimeIssues: [],
      steps: reportSteps(flow.entries, 'Replay action failed', redactor),
      test: testOf(run.confirmedFlows.indexOf(flow)),
    }));
  const firstBySimilarity = new Map<string, string>();
  return [...discovered, ...derived].map((flow) => {
    if (flow.origin !== 'discovered') return flow;
    const key = flowSimilarityKey(flow.title);
    if (!key) return flow;
    const firstId = firstBySimilarity.get(key);
    if (!firstId) {
      firstBySimilarity.set(key, flow.id);
      return flow;
    }
    return { ...flow, similarTo: firstId };
  });
}

/** What generating the test suite produced, for the report: how many tests, the helper files, and the problems. */
export interface ReportGeneration {
  generatedFlowCount?: number;
  fixtures?: string;
  /** Positions, among the runs' confirmed flows in order, of the flows left out of the suite. */
  skippedFlowIndexes?: number[];
  /** The generated tests; `flowIndex` is a position among the runs' confirmed flows, as above. */
  tests?: Array<ReportFlowTest & { flowIndex: number }>;
  issues?: ReportIssue[];
}

export function writeExecutionReport(
  batch: ExplorationBatch,
  command: 'explore' | 'run',
  execution: { id: string; startedAt: string },
  generation: ReportGeneration = {},
): ExecutionReport {
  const generatedTests = generation.generatedFlowCount ?? 0;
  // The flows passed to generation are the runs' confirmed flows one after the other, so a skipped flow's position
  // says which run it belonged to.
  const skippedPerRun = batch.runs.map(() => 0);
  const runStarts: number[] = [];
  let runStart = 0;
  batch.runs.forEach((run, runIndex) => {
    const runEnd = runStart + run.confirmedFlows.length;
    runStarts.push(runStart);
    skippedPerRun[runIndex] = (generation.skippedFlowIndexes ?? []).filter(
      (index) => index >= runStart && index < runEnd,
    ).length;
    runStart = runEnd;
  });
  const pageFaults = pageFaultFindings(batch.runs);
  const pictures = new ReportPictures();
  const artifacts = {
    reportJson: 'report.json',
    reportHtml: 'report.html',
    discovery: 'discovery.json',
    evidence: 'evidence.jsonl',
    ...(generatedTests > 0 ? { testSuite: 'discovered.spec.ts' } : {}),
    ...(generation.fixtures ? { fixtures: generation.fixtures } : {}),
  };
  const report = buildExecutionReport({
    executionId: execution.id,
    command,
    url: batch.args.url,
    startedAt: execution.startedAt,
    completedAt: new Date().toISOString(),
    scope: batch.args.scope,
    expectations: batch.args.expectations,
    generatedTests,
    artifacts,
    coverage: buildCoverage(
      batch.runs.map((run) => ({ persona: run.args.personaName ?? run.runName, entries: run.allEntries })),
      batch.args.url,
    ),
    cancelledBy: batch.cancelledBy,
    issues: [
      ...batch.evidenceIssues.map((issue): ReportIssue => ({
        source: 'evidence',
        severity: 'warning',
        line: issue.line,
        message: issue.reason,
      })),
      ...(generation.issues ?? []),
    ],
    runs: batch.runs.map((run, runIndex) => {
      const outcome = runOutcome(run);
      const faultsOfRun = pageFaults.get(run)!;
      const persona = run.args.personaName ? PERSONAS[run.args.personaName] : undefined;
      return {
        id: run.runId,
        name: run.runName,
        persona: run.args.personaName,
        personaIntent: outcome.personaIntent,
        personaTitle: persona?.name,
        personaSummary: persona?.summary,
        personaGroup: run.args.personaName ? personaGroupOf(run.args.personaName)?.title : undefined,
        maxSteps: run.args.maxSteps,
        scope: run.args.scope,
        expectations: run.args.expectations,
        flowsFound: run.discovery?.flows.length ?? 0,
        replayConfirmed: run.replayConfirmedIds.length,
        generatedTests: command === 'run' ? run.confirmedFlows.length - skippedPerRun[runIndex]! : 0,
        exhausted: outcome.exhausted,
        stopReason: outcome.stopReason,
        notFinished: run.discovery?.notFinished,
        safety: run.safety,
        runtimeErrors: run.runtimeErrors,
        flows: reportFlowsForRun(
          run,
          batch.redactor,
          (confirmedIndex) => {
            const test = generation.tests?.find(
              (candidate) => confirmedIndex >= 0 && candidate.flowIndex === runStarts[runIndex]! + confirmedIndex,
            );
            return test && { title: test.title, code: test.code, skipped: test.skipped, expected: test.expected };
          },
          faultsOfRun.byFlow,
          pictures,
        ),
        unrecordedSteps: unrecordedSteps(run, batch.redactor),
        findings: [...faultsOfRun.findings, ...run.findings],
        responseVariants: run.responseVariantAudits,
        browserLosses: run.browserLosses,
        error: run.error,
      };
    }),
  });
  const safeReport = batch.redactor.redact(report) as ExecutionReport;
  writeFileSync(join(batch.args.output, artifacts.reportJson), JSON.stringify(safeReport, null, 2) + '\n');
  pictures.write(batch.args.output);
  writeFileSync(join(batch.args.output, artifacts.reportHtml), renderHtmlReport(safeReport, pictures.byPath));
  return safeReport;
}
