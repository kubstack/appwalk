import type { ExecutionReport } from './contract.js';
import type { ReportCoverageEndpoint, ReportCoverageGroup } from './coverage.js';
import { escapeHtml, plural } from './html-report-format.js';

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
    ${failed.length > 0 ? `<ul class="endpoints">${failed.map(renderEndpoint).join('')}</ul>` : ''}
    ${coverage.groups.length > 0 ? `<h3>All addresses</h3>${coverage.groups.map(renderGroup).join('')}` : ''}
  </section>`;
}
