import type { ReportFlow, ReportRun, ReportStopReason } from './contract.js';
import { escapeHtml, metaRow, expectationTone } from './html-report-format.js';
import { renderFlow, renderRuntimeIssue } from './html-report-flow-view.js';

const STOP_REASON_LABEL: Record<ReportStopReason, string> = {
  completed: 'exploration completed',
  agent_stopped: 'the agent stopped',
  budget_exhausted: 'action budget used up',
  no_progress: 'stopped without progress',
  error: 'stopped by an error',
  cancelled: 'cancelled',
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** How the run ended and what safety did to it: the part of its coverage a flow list does not show. */
function renderRunFacts(run: ReportRun): string {
  const facts = [STOP_REASON_LABEL[run.stopReason]];
  if (run.safety.blockedRequests > 0) facts.push(`safety blocked ${plural(run.safety.blockedRequests, 'request')}`);
  if (run.safety.redirectedPastRules > 0) {
    facts.push(`${plural(run.safety.redirectedPastRules, 'request')} reached a blocked URL by redirect`);
  }
  return `<div class="scope"><span class="eyebrow">Run</span>${metaRow(facts.map(escapeHtml))}</div>`;
}

export function renderBrief(run: ReportRun): string {
  const scope = run.scope ? `<div class="scope"><span class="eyebrow">Scope</span>${escapeHtml(run.scope)}</div>` : '';
  const expectations =
    run.expectations.length > 0
      ? `<div class="expect"><span class="eyebrow">Expectations</span><ol>${run.expectationResults.map((result) => `<li>${escapeHtml(result.text)} <span class="chip ${expectationTone(result.status)}">${escapeHtml(result.status)}</span></li>`).join('')}</ol></div>`
      : '';
  return `<div class="brief">
    <h2>${escapeHtml(run.persona ?? run.name)}${run.personaIntent ? `<span class="intent ${escapeHtml(run.personaIntent)}">${escapeHtml(run.personaIntent)}</span>` : ''}</h2>
    ${scope}${expectations}${renderRunFacts(run)}
  </div>`;
}

export function renderCase(run: ReportRun, index: number, active: boolean): string {
  // Counts only baseline flows — derived response scenarios are nested under their baseline in
  // the detail view, so they shouldn't inflate the top-level "N flows" count here either.
  const baselineFlows = run.flows.filter((flow) => flow.origin !== 'derived');
  const confirmed = baselineFlows.filter((flow) => flow.replayConfirmed).length;
  const metaItems = [`${baselineFlows.length} flow${baselineFlows.length === 1 ? '' : 's'}`, `${confirmed} confirmed`];
  if (run.error) metaItems.push(`<span class="text-critical">failed</span>`);
  return `<button class="case" aria-current="${active}" data-case="run-${index}">
    <div class="case-top"><span class="case-name">${escapeHtml(run.persona ?? run.name)}</span>${run.personaIntent ? `<span class="intent ${escapeHtml(run.personaIntent)}">${escapeHtml(run.personaIntent)}</span>` : ''}</div>
    ${metaRow(metaItems).replace('class="meta-row"', 'class="meta-row case-meta"')}
  </button>`;
}

export function renderRunDetail(run: ReportRun, index: number, active: boolean): string {
  const errorNote = run.error
    ? `<div class="note critical"><span class="eyebrow">Run error</span><span>${escapeHtml(run.error)}</span></div>`
    : '';
  // Derived flows are confirmed response scenarios of a baseline flow, not independent flows —
  // nest them under that baseline instead of listing them as flat, unrelated top-level cards.
  const baselineFlows = run.flows.filter((flow) => flow.origin !== 'derived');
  const baselineIds = new Set(baselineFlows.map((flow) => flow.id));
  const derivedByParent = new Map<string, ReportFlow[]>();
  const orphanedDerived: ReportFlow[] = [];
  for (const flow of run.flows) {
    if (flow.origin !== 'derived') continue;
    if (!flow.parentFlowId || !baselineIds.has(flow.parentFlowId)) {
      // Its baseline is not here to nest it under; it is still a confirmed scenario and a test exists for it.
      orphanedDerived.push(flow);
      continue;
    }
    const siblings = derivedByParent.get(flow.parentFlowId) ?? [];
    siblings.push(flow);
    derivedByParent.set(flow.parentFlowId, siblings);
  }
  const shownFlows = [...baselineFlows, ...orphanedDerived];
  const flows =
    shownFlows.length > 0
      ? [
          ...baselineFlows.map((flow) => {
            const audit = run.responseVariants.find((candidate) =>
              flow.id.endsWith(`-flow-${candidate.flowIndex + 1}`),
            );
            return renderFlow(flow, derivedByParent.get(flow.id) ?? [], audit);
          }),
          ...orphanedDerived.map((flow) => renderFlow(flow)),
        ].join('')
      : `<p class="empty">No flows discovered in this run.</p>`;
  // What went wrong in the browser while exploring; the same kind of problem found during a flow's replay is shown
  // under that flow.
  const explorationIssues = run.runtimeErrors.filter((error) => error.phase === 'exploration' && !error.lifecycle);
  const explorationNote =
    explorationIssues.length > 0
      ? `<div class="note warning"><span class="eyebrow">Runtime · exploration</span>${explorationIssues.map(renderRuntimeIssue).join('')}</div>`
      : '';
  return `<section class="persona-detail" id="run-${index}"${active ? '' : ' hidden'}>
    ${renderBrief(run)}
    ${errorNote}${explorationNote}
    ${flows}
  </section>`;
}
