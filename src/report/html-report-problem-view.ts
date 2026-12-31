import { describeBrowserLoss, type ExecutionReport, type ReportSafety } from './contract.js';
import { escapeHtml, plural, summarizeReason } from './html-report-format.js';
import { dot } from './html-report-flow-view.js';
import type { ProblemView, ReportView } from './html-report-model.js';
import { renderNotTried } from './html-report-not-tried-view.js';
import { renderUnverifiedRequest } from './html-report-unverified-view.js';
import { proofFacts } from './html-report-proof-view.js';

function renderProblemRow({ state, title, summary, flow: view }: ProblemView): string {
  const { flow, run } = view;
  const facts = [
    escapeHtml(run.label),
    `${plural(flow.steps.length, 'step')} to repeat it`,
    ...proofFacts(view, state),
  ];
  return `<a class="problem-row" href="#${escapeHtml(flow.id)}">${dot(state)}<span class="text"><b>${escapeHtml(title)}</b><span>${escapeHtml(summarizeReason(summary))}</span><span class="muted small">${facts.join(' · ')}</span></span><span class="arrow" aria-hidden="true">›</span></a>`;
}

/** The problems of the execution itself, not of the application: evidence that could not be read, flows that could not
 * become tests, and runs that failed. */
function renderExecutionIssues(view: ReportView): string {
  const issues = [
    ...view.runs
      .filter(({ run }) => run.error)
      .map(({ run, name, anchor }) => ({
        tone: 'bad',
        text: `<a href="#${escapeHtml(anchor)}">${escapeHtml(name)}</a> failed: ${escapeHtml(run.error!)}`,
      })),
    ...view.runs.flatMap(({ run, name, anchor }) =>
      (run.browserLosses ?? []).map((loss) => ({
        tone: 'check',
        text: `<a href="#${escapeHtml(anchor)}">${escapeHtml(name)}</a>: ${escapeHtml(describeBrowserLoss(loss))}`,
      })),
    ),
    ...view.report.issues.map((issue) => ({
      tone: issue.severity === 'error' ? 'bad' : 'check',
      text: `${issue.source === 'evidence' ? `Evidence${issue.line === undefined ? '' : ` line ${issue.line}`}: ` : ''}${escapeHtml(issue.message)}`,
    })),
  ];
  if (issues.length === 0) return '';
  return `<div class="problem ${issues.some((issue) => issue.tone === 'bad') ? 'bad' : 'check'}"><h4>Issues with this run</h4><ul>${issues.map((issue) => `<li>${issue.text}</li>`).join('')}</ul></div>`;
}

function redirectSamples(report: ExecutionReport): ReportSafety['redirectSamples'] {
  const samples = new Map(
    report.runs
      .flatMap((run) => run.safety.redirectSamples)
      .map((sample) => [`${sample.method} ${sample.url}`, sample]),
  );
  return [...samples.values()].slice(0, 5);
}

/** A block rule that a redirect got past is not a limit on coverage but a rule that did not hold, so it is shown first
 * and even when nothing was blocked. */
function renderRedirectWarning(report: ExecutionReport): string {
  const count = report.summary.redirectedPastRules;
  if (count === 0) return '';
  return `<div class="problem check"><h4>${plural(count, 'request')} reached a blocked URL through a redirect</h4><p>The safety rules are applied to the first URL of a redirect chain only, so a redirect to a blocked URL was not stopped. Check what these requests did on the target.</p><ul>${redirectSamples(
    report,
  )
    .map((sample) => `<li><code>${escapeHtml(sample.method)} ${escapeHtml(sample.url)}</code></li>`)
    .join('')}</ul></div>`;
}

/** Shown with the problems: some of them may only come from what the pages were not given. */
function renderLeftOutNote(report: ExecutionReport): string {
  const sites = new Set(report.runs.flatMap((run) => run.safety.leftOutSites ?? []));
  if (sites.size === 0) return '';
  return `<div class="problem check"><h4>Pages were shown without what they load from ${plural(sites.size, 'other site')}</h4><p>The setup (<code>safety.loadOnlyFrom</code>) does not name these sites. Without their styles or scripts a page may look or behave differently, so check a problem with looks or a missing function against the full page.</p><ul>${[
    ...sites,
  ]
    .map((site) => `<li><code>${escapeHtml(site)}</code></li>`)
    .join('')}</ul></div>`;
}

export function renderProblemsView(view: ReportView): string {
  const group = (state: 'bad' | 'check', heading: string, note: string): string => {
    const problems = view.problems.filter((problem) => problem.state === state);
    if (problems.length === 0) return '';
    return `<h2>${heading} (${problems.length})</h2><p class="lead">${note}</p>${problems.map(renderProblemRow).join('')}`;
  };
  const groups = [
    group(
      'bad',
      'Confirmed problems',
      'Replay ran the same steps in a clean session and came across the problem again.',
    ),
    group(
      'check',
      'To check by hand',
      'A persona saw something odd, but Appwalk could not tell whether it is a bug. Each one says whether the steps were reproduced.',
    ),
  ].join('');
  return `<section class="view" id="problems" data-tab="problems">
    ${renderExecutionIssues(view)}${renderRedirectWarning(view.report)}${renderUnverifiedRequest(view.report)}${renderNotTried(view.report)}${renderLeftOutNote(view.report)}
    ${groups || `<h2>No problems reported</h2><p class="lead">No persona reported a problem. See <a href="#personas">what each of them tried</a>.</p>`}
  </section>`;
}
