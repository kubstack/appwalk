import type { ReportExpectationResult, ReportStopReason } from './contract.js';
import { decidingChecks, expectationLabel } from './expectation-results.js';
import { renderPassedChecks } from './html-report-check-view.js';
import { escapeHtml, expectationTone, plural } from './html-report-format.js';
import { dot, renderFlowRow, renderRuntimeIssues, renderSteps } from './html-report-flow-view.js';
import { FLOW_STATE_LABEL, FLOW_STATES, type FlowState, type ReportView, type RunView } from './html-report-model.js';

const STOP_REASON_LABEL: Record<ReportStopReason, string> = {
  completed: 'exploration completed',
  agent_stopped: 'the agent stopped',
  budget_exhausted: 'action budget used up',
  no_progress: 'stopped without progress',
  error: 'stopped by an error',
  cancelled: 'cancelled',
};

const INTENT_LABEL = { journey: 'Uses the app normally', challenge: 'Tries to break things' } as const;

function countIn(run: RunView, state: FlowState): number {
  return run.flows.filter((flow) => flow.state === state).length;
}

function renderCounts(run: RunView): string {
  const counts = FLOW_STATES.filter((state) => countIn(run, state) > 0).map(
    (state) => `<span class="state ${state}">${countIn(run, state)} ${FLOW_STATE_LABEL[state].toLowerCase()}</span>`,
  );
  if (run.run.error) counts.unshift('<span class="state bad">failed</span>');
  if (counts.length > 0) return counts.join(', ');
  const { unrecordedSteps } = run.run;
  return unrecordedSteps.length > 0 ? `${plural(unrecordedSteps.length, 'step')} without a result` : 'no flows';
}

function renderPersonaRow(run: RunView): string {
  const bar = FLOW_STATES.flatMap((state) =>
    Array.from({ length: countIn(run, state) }, () => `<i class="${state}"></i>`),
  );
  return `<a class="persona" href="#${escapeHtml(run.anchor)}"><span><b>${escapeHtml(run.name)}</b>${run.role ? `<span class="muted small">${escapeHtml(run.role)}</span>` : ''}</span><span class="about">${escapeHtml(run.run.personaSummary ?? '')}</span><span class="outcome"><span class="bar small" aria-hidden="true">${bar.join('')}</span><span class="small">${renderCounts(run)}</span></span><span class="arrow" aria-hidden="true">›</span></a>`;
}

/** Runs that found something first; the order of the runs decides between equals. */
function bySeverity(a: RunView, b: RunView): number {
  for (const state of ['bad', 'check', 'ok', 'limited'] as const) {
    const difference = countIn(b, state) - countIn(a, state);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function renderPersonasView(view: ReportView): string {
  return `<section class="view" id="personas" data-tab="personas"><h2>Personas</h2>
    <p class="lead">Each persona uses the app in its own way. Open one to see everything it tried, or go through <a href="#flows" data-filter="">${view.flows.length === 1 ? 'the one flow' : `all ${view.flows.length} flows`}</a>.</p>
    <div class="rows">${[...view.runs].sort(bySeverity).map(renderPersonaRow).join('')}</div>
  </section>`;
}

/** Every flow of the execution, the problems first; the order of the runs decides between equals. */
export function renderFlowsView(view: ReportView): string {
  const flows = FLOW_STATES.flatMap((state) => view.flows.filter((flow) => flow.state === state));
  const filters = FLOW_STATES.filter((state) => view.counts[state] > 0).map(
    (state) =>
      `<button type="button" data-filter="${state}" aria-pressed="false">${dot(state)}${FLOW_STATE_LABEL[state]} ${view.counts[state]}</button>`,
  );
  return `<section class="view" id="flows" data-tab="personas"><a class="back" href="#personas">‹ Personas</a><h2>All flows</h2>
    <div class="filters"><button type="button" data-filter="" aria-pressed="true">All ${view.flows.length}</button>${filters.join('')}</div>
    ${flows.map((flow) => renderFlowRow(flow, flow.run.label)).join('') || '<p class="empty">No flows were discovered.</p>'}
  </section>`;
}

/** What the persona did without saying what came of it, so that the report does not keep quiet about it. */
function renderUnrecorded({ name, run, flows }: RunView): string {
  const { unrecordedSteps: steps } = run;
  if (steps.length === 0) return '';
  const count =
    flows.length > 0 ? `${steps.length} more ${steps.length === 1 ? 'step' : 'steps'}` : plural(steps.length, 'step');
  return `<div class="unrecorded"><h3>${count} without a result</h3><p>${escapeHtml(name)} ended without saying what came of ${steps.length === 1 ? 'this step' : 'these steps'}. Appwalk did not repeat ${steps.length === 1 ? 'it, so it shows' : 'them, so they show'} neither that the app works nor that something is wrong.</p>${renderSteps(steps)}</div>`;
}

/** An expectation, how it ended, and what the checks that held looked at. */
function renderExpectationResult({ run, flows }: RunView, result: ReportExpectationResult): string {
  const { status } = result;
  const checks = decidingChecks(run, result);
  const problem =
    status === 'violated' ? flows.find(({ flow }) => flow.finding && result.flows.includes(flow.id)) : undefined;
  const label = expectationLabel(result, checks);
  const chip = problem
    ? `<a class="chip critical" href="#${escapeHtml(problem.flow.id)}">${label}</a>`
    : `<span class="chip ${expectationTone(status)}">${label}</span>`;
  const wasShownEarlier = checks.some(({ expectation }) => expectation.shownAfter !== undefined);
  return `<li>${escapeHtml(result.text)} ${chip}${status === 'met' ? renderPassedChecks(checks) : ''}${wasShownEarlier ? '<div class="muted small">It was shown, and was gone again when Appwalk checked.</div>' : ''}</li>`;
}

/** The page of one persona's run: what it was asked to do, how it ended, and every flow it tried. */
export function renderRunPage(view: RunView): string {
  const { run } = view;
  const facts = [
    run.personaGroup ?? '',
    run.personaIntent ? (INTENT_LABEL[run.personaIntent] ?? run.personaIntent) : '',
    STOP_REASON_LABEL[run.stopReason],
    run.safety.blockedRequests > 0 ? `safety blocked ${plural(run.safety.blockedRequests, 'request')}` : '',
    run.safety.redirectedPastRules > 0
      ? `${plural(run.safety.redirectedPastRules, 'request')} reached a blocked URL by redirect`
      : '',
  ].filter(Boolean);
  const expectations = run.expectationResults.map((result) => renderExpectationResult(view, result));
  return `<section class="view" id="${escapeHtml(view.anchor)}" data-tab="personas"><a class="back" href="#personas">‹ Personas</a>
    <header class="title"><h2>${escapeHtml(view.name)}${view.role ? ` <span>${escapeHtml(view.role)}</span>` : ''}</h2>
      ${run.personaSummary ? `<p>${escapeHtml(run.personaSummary)}</p>` : ''}
      <p class="small">${renderCounts(view)}</p><p class="muted small">${facts.map(escapeHtml).join(' · ')}</p></header>
    ${run.error ? `<div class="problem bad"><h4>The run failed</h4><p>${escapeHtml(run.error)}</p></div>` : ''}
    ${run.scope ? `<h4>Scope</h4><p>${escapeHtml(run.scope)}</p>` : ''}
    ${run.notFinished ? `<h4>Not finished</h4><p>${escapeHtml(run.notFinished)}</p>` : ''}
    ${expectations.length > 0 ? `<h4>Expectations</h4><ol class="expectations">${expectations.join('')}</ol>` : ''}
    ${view.flows.length > 0 || run.unrecordedSteps.length === 0 ? `<div class="rows">${view.flows.map((flow) => renderFlowRow(flow)).join('') || '<p class="empty">No flows discovered in this run.</p>'}</div>` : ''}
    ${renderUnrecorded(view)}
    ${renderRuntimeIssues(
      // The same kind of problem found during a flow's replay is shown on the page of that flow.
      run.runtimeErrors.filter((error) => error.phase === 'exploration' && !error.lifecycle),
      'Browser errors during exploration',
    )}
  </section>`;
}
