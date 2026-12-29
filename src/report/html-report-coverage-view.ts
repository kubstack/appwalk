import type { ExecutionReport } from './contract.js';
import type { ReportCoverageEndpoint, ReportCoverageGroup } from './coverage.js';
import { escapeHtml, plural } from './html-report-format.js';
import { SAFE_METHODS_TEXT } from '../safety/methods.js';

/** One report-level note on what the safety policy blocked: a reader comparing personas doesn't care which run hit
 * the block first, only that requests were blocked and why coverage looks thinner than the application is. */
function renderSafetyNote(report: ExecutionReport): string {
  const blocked = report.summary.safetyBlockedRequests;
  if (blocked === 0) return '';
  const byMethod = new Map<string, number>();
  for (const [method, count] of report.runs.flatMap((run) => Object.entries(run.safety.byMethod))) {
    byMethod.set(method, (byMethod.get(method) ?? 0) + count);
  }
  const samples = new Set(
    report.runs.flatMap((run) => run.safety.samples).map((sample) => `${sample.method} ${sample.url}`),
  );
  return `<div class="problem check"><h4>Safety policy blocked ${plural(blocked, 'request')}</h4><p>By default only ${SAFE_METHODS_TEXT} requests reach the application, so paths that change data (checkout, forms, deletes) stay under-covered. Against a disposable environment, pass <code>--allow-destructive</code> (<code>safety.allowDestructive</code>) to cover them, or let single addresses through with a URL allow rule. An address nothing depends on, such as visit statistics, can be named in <code>safety.ignoreBlocked</code>: it is still not sent, but no longer counts here.</p>
    <p class="small">Blocked by method: ${[...byMethod].map(([method, count]) => `${escapeHtml(method)} ×${count}`).join(', ')}</p>
    <ul>${[...samples]
      .slice(0, 5)
      .map((sample) => `<li><code>${escapeHtml(sample)}</code></li>`)
      .join('')}</ul></div>`;
}

function renderEndpoint(endpoint: ReportCoverageEndpoint): string {
  // A request that failed without any response has no status to show, only the failure.
  const noResponse = endpoint.errorVisits > endpoint.statuses.filter((status) => status >= 400).length;
  const statuses = [...endpoint.statuses.map(String), ...(noResponse ? ['no response'] : [])].join(', ') || '—';
  return `<li><span class="muted">${escapeHtml(endpoint.method)}</span><code>${escapeHtml(`${endpoint.origin ?? ''}${endpoint.path}`)}</code><span class="muted who">${escapeHtml(endpoint.personas.join(', '))}</span><span class="visits">${endpoint.visits}×</span><span class="${endpoint.errorVisits > 0 ? 'critical' : 'muted'}">${escapeHtml(statuses)}</span></li>`;
}

function renderGroup(group: ReportCoverageGroup): string {
  return `<details class="fold group-fold"><summary><b>${escapeHtml(group.prefix)}</b>${group.origin ? '<span class="tag">other origin</span>' : ''}<span class="muted">${plural(group.endpoints.length, 'address', 'addresses')}, ${plural(group.visits, 'request')}</span>${group.errorVisits > 0 ? `<span class="critical">${plural(group.errorVisits, 'error')}</span>` : ''}</summary><ul class="endpoints">${group.endpoints.map(renderEndpoint).join('')}</ul></details>`;
}

/** Coverage in short: only the addresses that failed are listed, everything else is folded away by area. */
export function renderCoverageView(report: ExecutionReport): string {
  const { coverage } = report;
  const failed = coverage.groups.flatMap((group) => group.endpoints).filter((endpoint) => endpoint.errorVisits > 0);
  const lead =
    coverage.totalEndpoints === 0
      ? 'No network activity was recorded.'
      : `The personas reached ${plural(coverage.totalEndpoints, 'address', 'addresses')} in ${plural(coverage.totalVisits, 'request')}. ${failed.length === 0 ? 'None of them failed.' : `${failed.length} of them failed at least once.`}`;
  return `<section class="view" id="coverage" data-tab="coverage"><h2>Coverage</h2><p class="lead">${lead}</p>
    ${renderSafetyNote(report)}
    ${failed.length > 0 ? `<ul class="endpoints">${failed.map(renderEndpoint).join('')}</ul>` : ''}
    ${coverage.groups.length > 0 ? `<h3>All addresses</h3>${coverage.groups.map(renderGroup).join('')}` : ''}
  </section>`;
}
