import { paint, streamSupportsColor, type LogTone } from '../logging/logger.js';
import { itemsWith, VERDICT_LABEL, VERDICTS, type RecheckResult, type RecheckVerdict } from '../recheck/result.js';
import { plural } from './html-report-format.js';
import { factsOf } from './recheck-words.js';
import { renderRows } from './terminal-summary.js';

const TONE: Record<RecheckVerdict, { tone: LogTone; sign: string }> = {
  stopped: { tone: 'error', sign: '✗' },
  'still-there': { tone: 'error', sign: '✗' },
  'cannot-tell': { tone: 'warn', sign: '?' },
  gone: { tone: 'success', sign: '✓' },
  works: { tone: 'success', sign: '✓' },
};

const WIDTH = Math.max(...Object.values(VERDICT_LABEL).map(({ length }) => length)) + 5;

/** What a check came to, for the terminal. What works is only counted. */
export function renderRecheckSummary(
  result: RecheckResult,
  path: string,
  out: NodeJS.WritableStream = process.stdout,
): string {
  const colorEnabled = streamSupportsColor(out);
  const line = (verdict: RecheckVerdict, text: string): string => {
    const { tone, sign } = TONE[verdict];
    return `${paint(`${sign} ${VERDICT_LABEL[verdict].toLowerCase()}`.padEnd(WIDTH), tone, colorEnabled)}${text}`;
  };
  const indent = ' '.repeat(WIDTH);
  const lines = VERDICTS.flatMap((verdict) => {
    const items = itemsWith(result, verdict);
    if (verdict === 'works') return items.length > 0 ? [line(verdict, plural(items.length, 'flow'))] : [];
    return items.flatMap((item) => [
      line(verdict, item.title),
      ...(verdict === 'gone' || verdict === 'still-there' ? [] : explanation(item).map((text) => indent + text)),
    ]);
  });
  const left = result.notRechecked.length;
  return [
    '',
    ...lines,
    ...(left > 0 ? ['', `${plural(left, 'more flow')} could not be checked this way, see the page.`] : []),
    ...(result.cancelled ? ['', 'Stopped before the end, so a part is missing.'] : []),
    '',
    ...renderRows([{ label: 'details', value: path }], colorEnabled, ''),
    '',
  ].join('\n');
}

function explanation(item: Parameters<typeof factsOf>[0]): string[] {
  const facts = factsOf(item).map(({ label, text }) => `${label.toLowerCase()}: ${text}`);
  return [...(facts.length > 0 ? [facts.join(', ')] : []), ...(item.reason ? [item.reason] : [])];
}
