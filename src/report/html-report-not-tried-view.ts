import type { ExecutionReport } from './contract.js';
import { escapeHtml, plural, renderTarget } from './html-report-format.js';
import { notTried } from './not-tried.js';

const LISTED = 8;

function renderList(items: string[]): string {
  const more = items.length > LISTED ? [`and ${items.length - LISTED} more`] : [];
  return `<ul>${[...items.slice(0, LISTED), ...more].map((item) => `<li>${item}</li>`).join('')}</ul>`;
}

const renderRequests = (requests: string[]): string =>
  renderList(requests.map((request) => `<code>${escapeHtml(request)}</code>`));

/** Stands before the problems, because a report without any says little when half of the application was not tried. */
export function renderNotTried(report: ExecutionReport): string {
  if (report.summary.safetyBlockedRequests === 0) return '';
  const { actions, requests, sharedAddresses } = notTried(report);
  const heading =
    actions.length > 0
      ? `Not tried: ${plural(actions.length, 'action')}, because the setup does not allow ${actions.length === 1 ? 'it' : 'them'}`
      : 'The setup stopped what the pages wanted to send';
  const known =
    actions.length > 0
      ? `<p>Appwalk stopped what could change the application, so what ${actions.length === 1 ? 'this action does' : 'these actions do'} is not known:</p>${renderList(
          actions.map(({ action, target }) => `${escapeHtml(action)}${target ? ` ${renderTarget(target)}` : ''}`),
        )}`
      : '';
  const advice =
    sharedAddresses.length > 0
      ? `<p><b>This application seems to send almost everything to one address</b>, also what only reads. A walk that only reads finds little here. Run it on a test copy with made-up data, where everything may be changed (<code>safety.allowDestructive</code>). Allowing only this address would let through everything too, deleting included:</p>${renderRequests(sharedAddresses)}`
      : `<p>What was stopped:</p>${renderRequests(requests)}<p>To try it, run Appwalk on a test copy of the application and name the addresses that may receive data in <code>safety.allow</code>, or allow everything with <code>safety.allowDestructive</code>. An address nothing depends on, such as visit statistics, can be named in <code>safety.ignoreBlocked</code>: it is still not sent, but no longer counts here.</p>`;
  return `<div class="problem check"><h4>${heading}</h4>${known}${advice}</div>`;
}
