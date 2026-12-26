import type { ExecutionReport, ReportRun, ReportSafety } from './contract.js';
import type { ReportCoverageEndpoint, ReportCoverageGroup } from './coverage.js';
import { escapeHtml, metaRow } from './html-report-format.js';
import { SAFE_METHODS_TEXT } from '../safety/methods.js';

/** Combines every run's own safety tally into one report-level view — a reader comparing
 * personas doesn't care which run hit the block first, only that mutation requests were blocked
 * by default and why coverage looks thinner than the application actually is. */
function aggregateSafety(runs: ReportRun[]): ReportSafety {
  const byMethod: Record<string, number> = {};
  const samples: ReportSafety['samples'] = [];
  const seen = new Set<string>();
  let blockedRequests = 0;
  let safetyRelatedRuntimeErrors = 0;
  let explorationBlocked = 0;
  let replayBlocked = 0;
  let redirectedPastRules = 0;
  const redirectSamples: ReportSafety['redirectSamples'] = [];
  const seenRedirects = new Set<string>();
  for (const run of runs) {
    redirectedPastRules += run.safety.redirectedPastRules;
    for (const sample of run.safety.redirectSamples) {
      const key = `${sample.phase}:${sample.method}:${sample.url}`;
      if (seenRedirects.has(key) || redirectSamples.length >= 10) continue;
      seenRedirects.add(key);
      redirectSamples.push(sample);
    }
    blockedRequests += run.safety.blockedRequests;
    safetyRelatedRuntimeErrors += run.safety.safetyRelatedRuntimeErrors;
    explorationBlocked += run.safety.explorationBlocked;
    replayBlocked += run.safety.replayBlocked;
    for (const [method, count] of Object.entries(run.safety.byMethod)) {
      byMethod[method] = (byMethod[method] ?? 0) + count;
    }
    for (const sample of run.safety.samples) {
      const key = `${sample.phase}:${sample.method}:${sample.url}`;
      if (seen.has(key) || samples.length >= 10) continue;
      seen.add(key);
      samples.push(sample);
    }
  }
  return {
    blockedRequests,
    explorationBlocked,
    replayBlocked,
    byMethod,
    samples,
    safetyRelatedRuntimeErrors,
    redirectedPastRules,
    redirectSamples,
  };
}

/** A block rule that a redirect got past is not a limit on coverage but a rule that did not hold, so it is shown even
 * when nothing was blocked. */
function renderRedirectNote(safety: ReportSafety): string {
  if (safety.redirectedPastRules === 0) return '';
  const samples = safety.redirectSamples
    .slice(0, 5)
    .map((sample) => `<div class="runtime-issue mono">${escapeHtml(sample.method)} ${escapeHtml(sample.url)}</div>`)
    .join('');
  return `<div class="note warning">
    <span class="eyebrow">${safety.redirectedPastRules} request${safety.redirectedPastRules === 1 ? '' : 's'} reached a blocked URL through a redirect</span>
    <span>A block rule is applied to the first URL of a redirect chain only, so a redirect to a blocked URL was not stopped. Check what these requests did on the target.</span>
    ${samples}
  </div>`;
}

function renderSafetyNote(safety: ReportSafety): string {
  if (safety.blockedRequests === 0) return renderRedirectNote(safety);
  const methodChips = Object.entries(safety.byMethod)
    .map(([method, count]) => `<div class="runtime-issue mono">${escapeHtml(method)} ×${count}</div>`)
    .join('');
  const samples = safety.samples
    .slice(0, 5)
    .map((sample) => `<div class="runtime-issue mono">${escapeHtml(sample.method)} ${escapeHtml(sample.url)}</div>`)
    .join('');
  const warning = `<div class="note warning">
    <span class="eyebrow">Safety policy blocked ${safety.blockedRequests} request${safety.blockedRequests === 1 ? '' : 's'}</span>
    <span>By default only ${SAFE_METHODS_TEXT} requests reach the application, so paths that change data (checkout, forms, deletes) stay under-covered. Against a disposable environment, pass <span class="mono">--allow-destructive</span> (<span class="mono">safety.allowDestructive</span>) to cover them, or let single addresses through with a URL allow rule.</span>
  </div>`;
  const detail = `<div class="note muted safety-detail">
    <span class="eyebrow">Blocked by method</span>
    ${methodChips}
    <span class="eyebrow safety-examples-label">Examples</span>
    ${samples}
  </div>`;
  return `${warning}${detail}${renderRedirectNote(safety)}`;
}

function renderCoverageEndpoint(endpoint: ReportCoverageEndpoint): string {
  // A request that failed without any response has no status to show, only the failure.
  const noResponse = endpoint.errorVisits > endpoint.statuses.filter((status) => status >= 400).length;
  const statusText =
    endpoint.errorVisits > 0
      ? `<span class="text-critical">${escapeHtml([...endpoint.statuses, ...(noResponse ? ['no response'] : [])].join(', '))}</span>`
      : endpoint.statuses.length > 0
        ? escapeHtml(endpoint.statuses.join(', '))
        : '—';
  return `<tr>
    <td class="mono">${escapeHtml(endpoint.method)}</td>
    <td class="mono">${escapeHtml(endpoint.path)}</td>
    <td class="mono">${endpoint.visits}</td>
    <td>${escapeHtml(endpoint.personas.join(', '))}</td>
    <td>${statusText}</td>
  </tr>`;
}

function renderCoverageGroup(group: ReportCoverageGroup): string {
  const errorNote =
    group.errorVisits > 0
      ? ` · <span class="text-critical">${group.errorVisits} error response${group.errorVisits === 1 ? '' : 's'}</span>`
      : '';
  return `<div class="cov-group">
    <div class="cov-group-head"><h3>${escapeHtml(group.prefix)}${group.origin ? ' <span class="eyebrow">other origin</span>' : ''}</h3>${metaRow([`${group.visits} request${group.visits === 1 ? '' : 's'}${errorNote}`])}</div>
    <div class="cov-table-wrap"><table class="cov-table">
      <thead><tr><th>Method</th><th>Path</th><th>Visits</th><th>Personas</th><th>Status</th></tr></thead>
      <tbody>${group.endpoints.map(renderCoverageEndpoint).join('')}</tbody>
    </table></div>
  </div>`;
}

export function renderCoverageView(report: ExecutionReport): string {
  const { coverage } = report;
  const safety = aggregateSafety(report.runs);
  const intro = `<p class="coverage-intro">${coverage.totalEndpoints} distinct endpoint${coverage.totalEndpoints === 1 ? '' : 's'} touched across ${coverage.totalVisits} request${coverage.totalVisits === 1 ? '' : 's'}, over ${report.summary.runs} persona run${report.summary.runs === 1 ? '' : 's'}.</p>`;
  const groups =
    coverage.groups.length > 0
      ? coverage.groups.map(renderCoverageGroup).join('')
      : `<p class="empty">No network activity was recorded.</p>`;
  return `<section id="view-coverage">
    ${intro}
    ${renderSafetyNote(safety)}
    <div class="coverage-groups">${groups}</div>
  </section>`;
}
