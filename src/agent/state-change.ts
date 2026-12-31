import type { NetworkEntry } from '../evidence/recorder.js';
import { isInfrastructureUrl } from '../url.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** The origins a flow ran on: where it started and where it ended (a login redirect can move it). */
export function flowOrigins(flowStartUrl: string, finalUrl: string): Set<string> {
  const origins = new Set<string>();
  for (const url of [flowStartUrl, finalUrl]) {
    try {
      origins.add(new URL(url).origin);
    } catch {
      // A URL that does not parse names no origin.
    }
  }
  return origins;
}

/**
 * A request the application itself made: to one of the flow's origins, and not infrastructure the browser or
 * the host adds on its own (see `isInfrastructureUrl`). Only these say anything about how the application
 * behaved; a third party's analytics, ads or widgets, and a same-origin beacon that fires on every page
 * transition, say nothing about it.
 */
export function isFlowRequest(url: string, origins: ReadonlySet<string>): boolean {
  try {
    return origins.has(new URL(url).origin) && !isInfrastructureUrl(url);
  } catch {
    return false;
  }
}

/**
 * A POST/PUT/PATCH/DELETE of the application that went through (2xx, or a 3xx redirect after the write) —
 * evidence a consequential action really happened, not just that a request was attempted. The one
 * definition of "the application changed state" that completion, preservation and stability all use.
 */
export function isSuccessfulStateChange(entry: NetworkEntry, origins: ReadonlySet<string>): boolean {
  return (
    STATE_CHANGING_METHODS.has(entry.method) &&
    entry.status !== undefined &&
    entry.status >= 200 &&
    entry.status < 400 &&
    isFlowRequest(entry.url, origins)
  );
}

/** The writes among these requests that went through more than once, each as "POST", the address and how many times. */
export function repeatedWrites(network: readonly NetworkEntry[], origins: ReadonlySet<string>): string[] {
  const counts = new Map<string, number>();
  for (const entry of network) {
    if (!isSuccessfulStateChange(entry, origins)) continue;
    const write = `${entry.method} ${entry.url}`;
    counts.set(write, (counts.get(write) ?? 0) + 1);
  }
  return [...counts].flatMap(([write, count]) => (count > 1 ? [`${write} (${count}×)`] : []));
}

export function hasSuccessfulStateChange(network: readonly NetworkEntry[], origins: ReadonlySet<string>): boolean {
  return network.some((entry) => isSuccessfulStateChange(entry, origins));
}
