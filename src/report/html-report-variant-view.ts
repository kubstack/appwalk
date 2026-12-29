import { escapeHtml, renderCode, renderTarget, summarizeReason } from './html-report-format.js';
import type { ReportView, ScenarioView } from './html-report-model.js';
import type { ReportResponseScenario } from './contract.js';

const MAX_VALUE_LENGTH = 120;

function renderJson(value: unknown): string {
  const text = JSON.stringify(value) ?? 'undefined';
  return escapeHtml(text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text);
}

const ASSERTION_TEXT: Record<string, string> = {
  visible: 'is visible',
  hidden: 'is hidden',
  checked: 'is checked',
  unchecked: 'is not checked',
  disabled: 'is disabled',
  enabled: 'is enabled',
  containsText: 'contains',
  value: 'has the value',
  count: 'has the count',
  urlContains: 'address contains',
  urlEquals: 'address is',
};

function renderExpectation({ assertion, locator, value }: ReportResponseScenario['expectation']): string {
  return [
    locator ? renderTarget(locator) : '',
    escapeHtml(ASSERTION_TEXT[assertion] ?? assertion),
    value === undefined ? '' : `<span class="value">${escapeHtml(value)}</span>`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** One scenario: what was changed in which response, and what the page had to show. */
export function renderScenario({ scenario, address, base, flow }: ScenarioView, withBase = false): string {
  const confirmed = scenario.status === 'confirmed';
  const changes = scenario.changes
    .map(
      (change) =>
        `<div><code>${escapeHtml(change.path.replace(/^\$\.?/, ''))}</code> ${change.from === undefined ? '' : `<span class="muted">${renderJson(change.from)}</span> <span aria-label="changed to">→</span> `}<b>${renderJson(change.to)}</b></div>`,
    )
    .join('');
  const links = [
    withBase ? `Variant of <a href="#${escapeHtml(base.flow.id)}">${escapeHtml(base.flow.title)}</a>` : '',
    flow ? `<a href="#${escapeHtml(flow.flow.id)}">Steps of this variant</a>` : '',
  ].filter(Boolean);
  return `<article class="card"><header><span class="dot ${confirmed ? 'ok' : 'open'}"></span><h3>${escapeHtml(scenario.name)}</h3><span class="state ${confirmed ? 'ok' : 'open'}">${confirmed ? 'Confirmed' : 'Not confirmed'}</span></header>
    <dl><div><dt>Response</dt><dd><code>${escapeHtml([scenario.method, address].filter(Boolean).join(' '))}</code></dd></div>
    <div><dt>Changed</dt><dd>${changes}</dd></div>
    <div><dt>Page must show</dt><dd>${renderExpectation(scenario.expectation)}</dd></div></dl>
    ${scenario.reason ? `<p class="reason">${escapeHtml(summarizeReason(scenario.reason))}</p>` : ''}
    ${links.length > 0 ? `<p class="muted small">${links.join(' · ')}</p>` : ''}
    ${flow?.flow.test ? `<details class="fold button"><summary>Show test</summary>${renderCode(flow.flow.test.code)}</details>` : ''}
  </article>`;
}

export function hasVariants(view: ReportView): boolean {
  return view.report.runs.some((run) => run.responseVariants.some((audit) => audit.enabled));
}

export function renderVariantsView(view: ReportView): string {
  const cards = view.scenarios.map((scenario) => renderScenario(scenario, true)).join('');
  return `<section class="view" id="variants" data-tab="variants"><h2>Response variants</h2>
    <p class="lead">What if the server answered differently? Appwalk replays a confirmed flow, changes a value in a real response, and checks that the page reacts.</p>
    ${cards ? `<div class="cards">${cards}</div>` : '<p class="empty">No variant could be tried. The page of each confirmed flow says why.</p>'}
  </section>`;
}
