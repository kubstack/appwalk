import { escapeHtml, renderCode } from './html-report-format.js';
import type { FlowView, ReportView } from './html-report-model.js';
import { EXPECTED_RESULT, SKIPPED_TEST_NOTE } from './html-report-proof-view.js';

function renderTest({ flow }: FlowView): string {
  const test = flow.test!;
  return `<details class="test"><summary><b>${escapeHtml(test.title)}</b>${test.skipped ? '' : `<span class="muted expected">${EXPECTED_RESULT[test.expected]}</span>`}<span class="arrow" aria-hidden="true">›</span>${test.skipped ? `<span class="muted small">${SKIPPED_TEST_NOTE}</span>` : ''}</summary>${renderCode(test.code)}<p class="small"><a href="#${escapeHtml(flow.id)}">Open the flow with its steps</a></p></details>`;
}

/** The generated tests, grouped by the persona whose flow each one came from. */
export function renderTestsView(view: ReportView): string {
  const { testSuite } = view.report.artifacts;
  const groups = view.runs
    .map((run) => ({ run, flows: [...run.flows, ...run.derived].filter(({ flow }) => flow.test) }))
    .filter(({ flows }) => flows.length > 0)
    .map(
      ({ run, flows }) =>
        `<div class="group"><header><a href="#${escapeHtml(run.anchor)}">${escapeHtml(run.name)}</a>${run.role ? `<span>${escapeHtml(run.role)}</span>` : ''}</header><div>${flows.map(renderTest).join('')}</div></div>`,
    );
  const intro = testSuite
    ? `<p class="lead">Playwright tests of the flows that Appwalk reproduced, in <code>${escapeHtml(testSuite)}</code>. <b>None of them has been run yet.</b> To run them:</p><code class="command">npx playwright test ${escapeHtml(testSuite)}</code>`
    : `<p class="empty">No tests were generated. ${view.report.command === 'explore' ? '<code>explore</code> only reports; use <code>run</code> to get tests.' : 'Only a flow that replay confirms becomes a test.'}</p>`;
  return `<section class="view" id="tests" data-tab="tests"><h2>Generated tests</h2>${intro}${groups.join('')}</section>`;
}
