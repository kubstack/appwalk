import { describeOutcome, type ExecutionReport } from './contract.js';
import { renderCoverageView } from './html-report-coverage-view.js';
import { REPORT_CSS } from './html-report-css.js';
import { renderFlowPage } from './html-report-flow-view.js';
import { escapeHtml, formatDate, formatDuration, plural } from './html-report-format.js';
import {
  buildReportView,
  FLOW_STATE_LABEL,
  FLOW_STATES,
  type ProblemView,
  type ReportView,
} from './html-report-model.js';
import { renderFlowsView, renderPersonasView, renderRunPage } from './html-report-persona-view.js';
import { renderProblemsView } from './html-report-problem-view.js';
import { notTried } from './not-tried.js';
import { unverified } from './unverified.js';
import { REPORT_SCRIPT } from './html-report-script.js';
import { renderTestsView } from './html-report-test-view.js';
import { hasVariants, renderVariantsView } from './html-report-variant-view.js';

/**
 * Renders report.html over the same `ExecutionReport` data that drives report.json: a header with the result, tabs for
 * the problems, the personas, the tests, the response variants and the coverage, and a page of its own for every
 * persona and every flow.
 */

function problemCount({ problems }: ReportView, state: ProblemView['state']): number {
  return problems.filter((problem) => problem.state === state).length;
}

/** The result in one line. What went wrong with the execution itself comes before what it found. */
function headline(view: ReportView): string {
  const { report } = view;
  const [bad, check] = [problemCount(view, 'bad'), problemCount(view, 'check')];
  if (report.summary.cancelled) return 'Stopped before finishing';
  if (report.summary.errors > 0 || report.issues.some((issue) => issue.severity === 'error')) {
    return 'The run did not finish cleanly';
  }
  if (bad > 0) return `${plural(bad, 'confirmed problem')}${check > 0 ? `, ${check} to check` : ''}`;
  if (check > 0) return `${plural(check, 'problem')} to check`;
  const { notFinished, expectations } = unverified(report.runs);
  const open = notTried(report).actions.length + notFinished.length + expectations.length;
  return open > 0 ? 'No problems found, but not everything was tried' : 'No problems found';
}

/** How the flows ended, as a bar in proportion and as numbers that lead to the flows behind them. */
function renderBreakdown(view: ReportView): string {
  const { flows, counts } = view;
  if (flows.length === 0) return '';
  const segments = FLOW_STATES.filter((state) => counts[state] > 0).map(
    (state) => `<i class="${state}" style="flex-grow:${counts[state]}"></i>`,
  );
  const numbers = FLOW_STATES.filter((state) => counts[state] > 0).map((state) => {
    const isProblem = state === 'bad' || state === 'check';
    const count = isProblem ? problemCount(view, state) : counts[state];
    return `<a data-filter="${state}" href="#${isProblem ? 'problems' : 'flows'}"><span class="dot ${state}"></span><b>${count}</b><span>${FLOW_STATE_LABEL[state]}</span></a>`;
  });
  return `<div class="bar" aria-hidden="true">${segments.join('')}</div><div class="breakdown">${numbers.join('')}</div>`;
}

function renderTabs(view: ReportView): string {
  const count = (label: string, value: number): string => (value > 0 ? `${label} ${value}` : label);
  const tabs = [
    ['problems', count('Problems', view.problems.length)],
    ['personas', count('Personas', view.runs.length)],
    ['tests', count('Tests', view.report.summary.generatedTests)],
    ...(hasVariants(view) ? [['variants', count('Variants', view.scenarios.length)]] : []),
    ['coverage', 'Coverage'],
  ];
  return `<nav class="tabs" aria-label="Report">${tabs.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</nav>`;
}

/** `pictures` holds the JPEG data in base64 of the pictures the report names, by their path: a report that is sent on its
 * own shows them too. */
export function renderHtmlReport(report: ExecutionReport, pictures: ReadonlyMap<string, string> = new Map()): string {
  const view = buildReportView(report, pictures);
  // Exit code 1 means confirmed findings and nothing else, which the headline already says.
  const stamp = describeOutcome(report);
  const pages = [
    renderProblemsView(view),
    renderPersonasView(view),
    renderFlowsView(view),
    renderTestsView(view),
    ...(hasVariants(view) ? [renderVariantsView(view)] : []),
    renderCoverageView(report),
    ...view.runs.map(renderRunPage),
    ...view.runs.flatMap((run) => [...run.flows, ...run.derived]).map((flow) => renderFlowPage(flow, view)),
  ];

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(report.url)} — Appwalk report</title>
<script>document.documentElement.classList.add('js')</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono&display=swap">
<style>
${REPORT_CSS}
</style>
</head>
<body>
<header class="head"><div class="wrap">
  <div class="top"><b>${escapeHtml(report.url)}</b><span class="muted">${formatDate(report.startedAt)} · ${escapeHtml(formatDuration(report.startedAt, report.completedAt))}</span></div>
  <div class="result">
    <h1>${escapeHtml(headline(view))}</h1>
    ${report.exitCode === 1 && view.counts.bad > 0 ? '' : `<div class="stamp ${stamp.tone}"><span class="dot"></span>${escapeHtml(stamp.label)}</div>`}
    ${renderBreakdown(view)}
  </div>
  ${renderTabs(view)}
</div></header>
<main class="wrap">
${pages.join('\n')}
</main>
<footer class="wrap">Generated by Appwalk <code>${escapeHtml(report.command)}</code>, execution <code>${escapeHtml(report.executionId)}</code></footer>
<script>${REPORT_SCRIPT}</script>
</body>
</html>`;
}
