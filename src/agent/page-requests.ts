import type { NetworkEntry } from '../evidence/recorder.js';
import { pageContent } from './page-content.js';
import { isInfrastructureUrl } from '../url.js';

const LISTED_CALLS = 8;

/**
 * What an action made the page's own scripts call, for the agent: the page shows what came back, not where it
 * came from, and that address is where the page's API lives, on this origin or on another one. Assets, the
 * navigation itself and the platform's own beacons are left out.
 */
export function pageRequestsNote(network: readonly NetworkEntry[]): string | undefined {
  const calls = new Map<string, number>();
  for (const entry of network) {
    if (!entry.fromScript || isInfrastructureUrl(entry.url)) continue;
    const line = `${entry.method} ${entry.url} → ${entry.status ?? 'no response'}`;
    calls.set(line, (calls.get(line) ?? 0) + 1);
  }
  if (calls.size === 0) return undefined;
  const lines = [...calls].map(([line, count]) => `- ${line}${count > 1 ? ` (${count}×)` : ''}`);
  const listed = lines.slice(0, LISTED_CALLS);
  if (lines.length > LISTED_CALLS) listed.push(`- and ${lines.length - LISTED_CALLS} more`);
  return `The page's scripts made these calls during this action:\n${pageContent(listed.join('\n'))}`;
}
