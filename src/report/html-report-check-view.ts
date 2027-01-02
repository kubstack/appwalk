import type { ExpectationAssertion } from '../types.js';
import type { CheckStep } from './expectation-results.js';
import { escapeHtml, renderTarget } from './html-report-format.js';

export const ASSERTION_TEXT: Record<ExpectationAssertion, string> = {
  visible: 'is visible',
  appeared: 'appeared',
  stayed: 'stayed',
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
  fitsWidth: 'the page fits the width of the screen',
  lacksFault: 'is shown without the fault',
  keepsFocus: 'the page kept the keyboard focus',
  dialogSaid: 'said',
  fileContains: 'contains',
  fileLacks: 'does not contain',
  unknown: 'could not be checked',
};

interface Check {
  assertion: ExpectationAssertion;
  target?: string;
  value?: string;
  expectedCount?: number;
}

/** What a check asks of the page, as a person would say it. */
export function renderCheck({ assertion, target, value, expectedCount }: Check): string {
  const wanted = value ?? expectedCount;
  return [
    target ? renderTarget(target) : '',
    ASSERTION_TEXT[assertion],
    wanted === undefined ? '' : `<span class="value">${escapeHtml(String(wanted))}</span>`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** What the checks that held looked at. The same check made on several pages is told once, with how often. */
export function renderPassedChecks(checks: readonly CheckStep[]): string {
  const times = new Map<string, number>();
  for (const { target, value, expectation } of checks) {
    const { assertion, expectedCount } = expectation;
    const check = renderCheck({ assertion, target, value, expectedCount });
    times.set(check, (times.get(check) ?? 0) + 1);
  }
  const lines = [...times].map(([check, count]) => `<li>${check}${count > 1 ? ` ×${count}` : ''}</li>`);
  return `<ul class="checks muted small">${lines.join('')}</ul>`;
}
