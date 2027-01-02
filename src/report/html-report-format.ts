import { parseTextLocator, type TextLocatorMethod } from '../locator-syntax.js';
import { stripTerminalControls } from '../security/terminal-controls.js';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cleanDiagnostic(value: string): string {
  return stripTerminalControls(value.replace(/\r\n?/g, '\n').replace(/\ufffd\[[0-?]*[ -/]*[@-~]/g, '')).trim();
}

/** A Playwright error carries the human-readable reason on its first line, then a "Call log:"
 * trace (locator resolution, retry attempts, the full outerHTML of the element) meant for a
 * terminal or evidence.jsonl, not this report. Keep only the sentence a reader can act on. */
export function summarizeReason(value: string): string {
  const cleaned = cleanDiagnostic(value);
  const [firstLine] = cleaned.split(/\n\s*Call log:/i);
  return (firstLine ?? cleaned).trim();
}

export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : many}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return escapeHtml(iso);
  const time = date.toISOString().slice(11, 16);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${time} UTC`;
}

export function formatDuration(startedAt: string, completedAt: string): string {
  const ms = new Date(completedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'unavailable';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/** The colour of an expectation outcome: met passes, violated fails, the rest says nothing either way. */
export function expectationTone(status: 'met' | 'violated' | 'unknown' | 'unchecked'): string {
  return status === 'met' ? 'success' : status === 'violated' ? 'critical' : 'muted';
}

const FOUND_BY: Record<TextLocatorMethod, string> = {
  getByLabel: 'field',
  getByPlaceholder: 'field',
  getByAltText: 'image',
  getByTitle: 'element',
};

const QUOTED = String.raw`"((?:[^"\\]|\\.)*)"`;

/** The locators that say what an element is called, with what it is. An id does not say the latter. */
const NAMED_BY: ReadonlyArray<{ pattern: RegExp; kind?: string }> = [
  { pattern: new RegExp(`^text=${QUOTED}$`), kind: 'text' },
  { pattern: /^text=([^"'/>][^>]*)$/, kind: 'text' },
  // A regular expression without anything but plain characters is a text too.
  { pattern: /^text=\/((?:\\[^\w\s]|[^\\/.*+?()[\]{}|^$])+)\/i?$/, kind: 'text' },
  { pattern: new RegExp(String.raw`^a\[href=${QUOTED}\]$`), kind: 'link' },
  { pattern: new RegExp(String.raw`^(?:input|select|textarea)\[name=${QUOTED}\]$`), kind: 'field' },
  { pattern: new RegExp(String.raw`^\[(?:id|data-testid)=${QUOTED}\]$`) },
];
const ROLE_AND_NAME = new RegExp(String.raw`^role=([\w-]+)\[name=${QUOTED}(?: [is])?\]$`);

const unescapeQuoted = (text: string): string =>
  text.replace(/\\(.)/g, (_, character: string) => (character === 'n' || character === 't' ? ' ' : character));

function describeElement(locator: string): { name: string; kind?: string } | undefined {
  const role = ROLE_AND_NAME.exec(locator);
  if (role) return { name: unescapeQuoted(role[2]!), kind: role[1] };
  for (const { pattern, kind } of NAMED_BY) {
    const name = pattern.exec(locator)?.[1];
    if (name) return { name: unescapeQuoted(name), kind };
  }
  const method = parseTextLocator(locator);
  return method?.text.kind === 'string' ? { name: method.text.text, kind: FOUND_BY[method.method] } : undefined;
}

/** Where a locator goes through other elements, the last one is what it is about. */
function describeLocator(locator: string): { name: string; kind?: string } | undefined {
  const inner = locator.lastIndexOf(' >> ');
  return describeElement(locator) ?? (inner < 0 ? undefined : describeElement(locator.slice(inner + ' >> '.length)));
}

/** A locator as a person would say it: what the element is called and what it is. The locator itself stays in the
 * tooltip; one that says neither is shown as it is. An id does not tell what it belongs to, so `unnamedKind` does. */
export function renderTarget(target: string, unnamedKind = 'element'): string {
  const [, locator, place] = /^(.*?)(?: >> nth=(\d+))?$/s.exec(target)!;
  const described = describeLocator(locator!);
  if (!described?.name) return `<code>${escapeHtml(target)}</code>`;
  const { name, kind = unnamedKind } = described;
  // Appwalk takes the first link to an address by itself, so that one is not worth a word.
  const which = place === undefined || (kind === 'link' && place === '0') ? '' : `, match ${Number(place) + 1}`;
  return `<b class="target" title="${escapeHtml(target)}">${escapeHtml(name)}</b> <span class="muted">${escapeHtml(kind)}${which}</span>`;
}

/** The same without the markup: what the element is called, or the locator when it has no name. */
export function targetInWords(target: string): string {
  const name = describeLocator(target.replace(/ >> nth=\d+$/, ''))?.name;
  return name ? `“${name}”` : target;
}

/** Generated code, with its strings set apart. */
export function renderCode(code: string): string {
  const html = escapeHtml(code).replace(/&#39;(?:\\.|(?!&#39;).)*&#39;/g, (match) => `<i>${match}</i>`);
  return `<pre class="code">${html}</pre>`;
}
