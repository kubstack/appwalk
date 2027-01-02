import { join } from 'node:path';
import { chip, dim, paint, streamSupportsColor, type LogTone } from '../logging/logger.js';
import { EXIT_CODES } from '../exit-codes.js';
import { describeOutcome, type ExecutionReport, type OutcomeDescription, type ReportFlowTest } from './contract.js';

export interface ArtifactRow {
  label: string;
  value: string;
}

/** What the files with the tests are called in the lists. */
export const SPEC_LABEL: Record<ReportFlowTest['expected'], string> = {
  pass: 'tests of what works',
  fail: 'tests of problems',
};

/** A dim label + plain value, aligned to the widest label in the group. No border, no bar —
 * just indentation, matching how every other line in the app expresses structure. */
export function renderRows(rows: ArtifactRow[], colorEnabled: boolean, indent = '  '): string[] {
  const width = Math.max(...rows.map((row) => row.label.length));
  return rows.map((row) => `${indent}${dim(row.label.padEnd(width), colorEnabled)}  ${row.value}`);
}

/** Renders a titled block of label/path rows with dynamically computed alignment — never
 * hand-counted spaces, so it never drifts when a label or path changes length. */
export function renderArtifactPanel(
  title: string,
  rows: ArtifactRow[],
  out: NodeJS.WritableStream = process.stdout,
): string {
  const colorEnabled = streamSupportsColor(out);
  return `\n${chip(title, colorEnabled)}\n${renderRows(rows, colorEnabled).join('\n')}\n`;
}

const OUTCOME_TONE: Record<OutcomeDescription['tone'], LogTone> = {
  success: 'success',
  warning: 'warn',
  critical: 'error',
};

function outcomeFor(report: ExecutionReport): { tone: LogTone; message: string } {
  const { tone, label } = describeOutcome(report);
  const pointer =
    report.exitCode === EXIT_CODES.findings
      ? ' — see report.html'
      : report.exitCode === EXIT_CODES.executionError
        ? ' — see report.json for details'
        : '';
  return { tone: OUTCOME_TONE[tone], message: `${label}${pointer}` };
}

/** Renders the same `ExecutionReport` that drives report.json/report.html as a terminal panel,
 * so the CLI summary can never drift from what's actually in the report. `baseDir` (the
 * execution's output directory) turns the report's relative artifact filenames — relative so
 * report.html can link to them — back into full paths for a human reading the terminal. */
export function renderExecutionSummary(
  report: ExecutionReport,
  baseDir: string,
  out: NodeJS.WritableStream = process.stdout,
): string {
  const colorEnabled = streamSupportsColor(out);
  const { summary } = report;
  const path = (name: string) => join(baseDir, name);
  const stats: ArtifactRow[] = [
    { label: 'runs', value: String(summary.runs) },
    { label: 'flows found', value: String(summary.flowsFound) },
    { label: 'replay-confirmed', value: String(summary.replayConfirmed) },
    ...(summary.generatedTests > 0 ? [{ label: 'tests generated', value: String(summary.generatedTests) }] : []),
    ...(summary.confirmedFindings + summary.suspectedFindings > 0
      ? [
          {
            label: 'findings',
            value: `${summary.confirmedFindings} confirmed, ${summary.suspectedFindings} suspected`,
          },
        ]
      : []),
    ...(summary.needsReview > 0 ? [{ label: 'needs review', value: `${summary.needsReview} flow(s)` }] : []),
    ...(summary.errors > 0 ? [{ label: 'runs failed', value: String(summary.errors) }] : []),
    ...(summary.evidenceWarnings > 0
      ? [{ label: 'issues', value: `${summary.evidenceWarnings}, see the report` }]
      : []),
    ...(summary.safetyBlockedRequests > 0
      ? [{ label: 'safety blocked', value: `${summary.safetyBlockedRequests} request(s)` }]
      : []),
    ...(summary.redirectedPastRules > 0
      ? [{ label: 'redirected past rule', value: `${summary.redirectedPastRules} request(s) reached a blocked URL` }]
      : []),
    ...(summary.runtimeErrors > 0 ? [{ label: 'runtime errors', value: String(summary.runtimeErrors) }] : []),
  ];
  const artifacts: ArtifactRow[] = [
    { label: 'report json', value: path(report.artifacts.reportJson) },
    { label: 'report html', value: path(report.artifacts.reportHtml) },
    { label: 'discovery', value: path(report.artifacts.discovery) },
    { label: 'evidence', value: path(report.artifacts.evidence) },
    ...(['pass', 'fail'] as const).flatMap((expected) => {
      const file = report.artifacts.tests?.[expected];
      return file ? [{ label: SPEC_LABEL[expected], value: path(file) }] : [];
    }),
    ...(report.artifacts.fixtures ? [{ label: 'fixtures', value: path(report.artifacts.fixtures) }] : []),
  ];
  const outcome = outcomeFor(report);
  return [
    `\n${chip('Summary', colorEnabled)}`,
    ...renderRows(stats, colorEnabled),
    '',
    ...renderRows(artifacts, colorEnabled),
    '',
    `  ${paint(outcome.message, outcome.tone, colorEnabled)}`,
    '',
  ].join('\n');
}
