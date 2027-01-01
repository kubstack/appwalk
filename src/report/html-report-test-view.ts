import type { ReportFlowTest } from './contract.js';
import { escapeHtml, renderCode } from './html-report-format.js';
import type { FlowView, ReportView } from './html-report-model.js';
import { SKIPPED_TEST_NOTE } from './html-report-proof-view.js';

type ExpectedResult = ReportFlowTest['expected'];

const PARTS: Record<ExpectedResult, { title: string; lead: string }> = {
  pass: { title: 'What works', lead: 'Every test here should pass. A red one means that something changed.' },
  fail: {
    title: 'Problems',
    lead: 'Every test here fails until its problem is fixed. That includes problems you still have to check by hand.',
  },
};

function renderTest({ flow }: FlowView): string {
  const test = flow.test!;
  return `<details class="test"><summary><b>${escapeHtml(test.title)}</b><span class="arrow" aria-hidden="true">›</span>${test.skipped ? `<span class="muted small">${SKIPPED_TEST_NOTE}</span>` : ''}</summary>${renderCode(test.code)}<p class="small"><a href="#${escapeHtml(flow.id)}">Open the flow with its steps</a></p></details>`;
}

/** The tests of one file, grouped by the persona whose flow each one came from. */
function renderPart(view: ReportView, expected: ExpectedResult): string {
  const file = view.report.artifacts.tests?.[expected];
  if (!file) return '';
  const groups = view.runs
    .map((run) => ({
      run,
      flows: [...run.flows, ...run.derived].filter(({ flow }) => flow.test?.expected === expected),
    }))
    .filter(({ flows }) => flows.length > 0);
  const count = groups.reduce((total, { flows }) => total + flows.length, 0);
  const { title, lead } = PARTS[expected];
  return `<h3>${title} (${count})</h3><p class="lead">${lead}</p><code class="command">npx playwright test ${escapeHtml(file)}</code>${groups
    .map(
      ({ run, flows }) =>
        `<div class="group"><header><a href="#${escapeHtml(run.anchor)}">${escapeHtml(run.name)}</a>${run.role ? `<span>${escapeHtml(run.role)}</span>` : ''}</header><div>${flows.map(renderTest).join('')}</div></div>`,
    )
    .join('')}`;
}

/** The generated tests: of what works, and of the problems. */
export function renderTestsView(view: ReportView): string {
  const parts = (['pass', 'fail'] as const).map((expected) => renderPart(view, expected)).join('');
  const intro = parts
    ? '<p class="lead">Playwright tests of the flows that Appwalk reproduced. <b>None of them has been run yet.</b></p>'
    : `<p class="empty">No tests were generated. ${view.report.command === 'explore' ? '<code>explore</code> only reports; use <code>run</code> to get tests.' : 'Only a flow that replay confirms becomes a test.'}</p>`;
  return `<section class="view" id="tests" data-tab="tests"><h2>Generated tests</h2>${intro}${parts}</section>`;
}
