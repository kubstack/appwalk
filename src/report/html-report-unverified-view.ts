import type { ExecutionReport } from './contract.js';
import { expectationLabel } from './expectation-results.js';
import { escapeHtml } from './html-report-format.js';
import { unverified } from './unverified.js';

const renderItems = (items: string[]): string => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;

/** Stands before the problems, because a report without any says nothing about what was not verified. */
export function renderUnverifiedRequest({ runs }: ExecutionReport): string {
  const { notFinished, expectations } = unverified(runs);
  if (notFinished.length + expectations.length === 0) return '';
  const said = notFinished.map(
    (run) =>
      `${escapeHtml(run.notFinished)}<div class="muted small">${escapeHtml(run.personaTitle ?? run.name)}, with ${run.maxSteps} actions</div>`,
  );
  const open = expectations.map(
    (result) => `${escapeHtml(result.text)} <span class="muted">(${expectationLabel(result, [])})</span>`,
  );
  return `<div class="problem check"><h4>Part of what you asked for was not verified</h4>
    ${said.length > 0 ? `<p>Not finished, in the words of the persona:</p>${renderItems(said)}` : ''}
    ${open.length > 0 ? `<p>Expectations without an answer:</p>${renderItems(open)}` : ''}
    <p>To verify it, run a walk with only this part as the scope, or give the persona more actions (<code>maxSteps</code>).</p></div>`;
}
