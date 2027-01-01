import type { EvidenceEntry } from '../evidence/log.js';
import { isInfrastructureUrl } from '../url.js';

export interface ReportCoverageEndpoint {
  /** Set only for a request to another origin than the application's (a sibling API, a CDN, analytics). */
  origin?: string;
  method: string;
  path: string;
  visits: number;
  personas: string[];
  errorVisits: number;
  statuses: number[];
}

export interface ReportCoverageGroup {
  /** The first path segment for the application's own requests; the host for another origin's. */
  prefix: string;
  /** Set when the group holds the requests to another origin than the application's. */
  origin?: string;
  visits: number;
  errorVisits: number;
  endpoints: ReportCoverageEndpoint[];
}

export interface ReportCoverage {
  groups: ReportCoverageGroup[];
  totalEndpoints: number;
  totalVisits: number;
  totalErrorVisits: number;
}

function locationOf(url: string): { origin: string; path: string } | undefined {
  if (isInfrastructureUrl(url)) return undefined;
  try {
    const parsed = new URL(url);
    return { origin: parsed.origin, path: parsed.pathname || '/' };
  } catch {
    return undefined;
  }
}

/** Groups by the first path segment ("/checkout/step-2" -> "checkout") — mechanical, not
 * inferred, so it works the same for any application's own URL structure. */
function groupOf(path: string): string {
  return path.split('/').filter(Boolean)[0] ?? '(root)';
}

interface Hit {
  /** Undefined for the application's own origin. */
  origin?: string;
  method: string;
  path: string;
  persona: string;
  status?: number;
  /** The request got no response at all (connection reset, timeout, refused). */
  failed?: boolean;
}

/** Aggregates real network traffic recorded during exploration into "what did we actually touch"
 * — every distinct method+path, how many times, by which personas, and where an error status or a failure to get any
 * response showed up. Grouped by URL prefix so a reader can scan by area of the application rather than by raw
 * endpoint list. Requests to other origins (a sibling API, a CDN, analytics) are kept apart, one group per origin,
 * so they never read as the application's own endpoints. What a page of another site asked for is left out. Derived
 * entirely from evidence already captured for other purposes; no additional crawling or browsing happens to build
 * this. */
export function buildCoverage(
  runs: Array<{ persona: string; entries: EvidenceEntry[] }>,
  applicationUrl: string,
): ReportCoverage {
  const applicationOrigin = locationOf(applicationUrl)?.origin;
  const hitOf = (url: string, method: string, persona: string, outcome: Pick<Hit, 'status' | 'failed'>) => {
    const location = locationOf(url);
    if (!location) return undefined;
    const origin = location.origin === applicationOrigin ? undefined : location.origin;
    const hit: Hit = { ...(origin ? { origin } : {}), method: method.toUpperCase(), path: location.path, persona };
    return { ...hit, ...outcome };
  };
  const hits: Hit[] = [];
  for (const run of runs) {
    for (const entry of run.entries) {
      for (const net of entry.network) {
        if (net.foreignPage) continue;
        // A response Appwalk fabricated is a visit, but its status is not the endpoint's.
        const found = hitOf(net.url, net.method, run.persona, net.simulated ? {} : { status: net.status });
        if (found) hits.push(found);
      }
      // A request that failed has no response, so it left no network entry; the failure is the only trace of it. A
      // block by the safety guard is Appwalk's doing and a cancel during navigation is routine, neither says anything
      // about the endpoint. A failure Appwalk staged still visited the endpoint, but the failure is not the endpoint's.
      for (const error of entry.runtimeErrors ?? []) {
        if (error.kind !== 'request_failed' || error.safetyRelated || error.lifecycle || error.foreignPage) continue;
        if (!error.method || !error.url) continue;
        const found = hitOf(error.url, error.method, run.persona, error.simulated ? {} : { failed: true });
        if (found) hits.push(found);
      }
    }
  }

  const endpoints = new Map<string, ReportCoverageEndpoint>();
  for (const hit of hits) {
    const key = `${hit.origin ?? ''} ${hit.method} ${hit.path}`;
    let endpoint = endpoints.get(key);
    if (!endpoint) {
      endpoint = {
        ...(hit.origin ? { origin: hit.origin } : {}),
        method: hit.method,
        path: hit.path,
        visits: 0,
        personas: [],
        errorVisits: 0,
        statuses: [],
      };
      endpoints.set(key, endpoint);
    }
    endpoint.visits += 1;
    if (!endpoint.personas.includes(hit.persona)) endpoint.personas.push(hit.persona);
    if (hit.failed) endpoint.errorVisits += 1;
    if (hit.status !== undefined) {
      if (hit.status >= 400) endpoint.errorVisits += 1;
      if (!endpoint.statuses.includes(hit.status)) endpoint.statuses.push(hit.status);
    }
  }
  for (const endpoint of endpoints.values()) {
    endpoint.personas.sort();
    endpoint.statuses.sort((a, b) => a - b);
  }

  const groups = new Map<string, ReportCoverageGroup>();
  for (const endpoint of endpoints.values()) {
    const prefix = endpoint.origin ? new URL(endpoint.origin).host : groupOf(endpoint.path);
    const groupKey = `${endpoint.origin ?? ''} ${prefix}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        prefix,
        ...(endpoint.origin ? { origin: endpoint.origin } : {}),
        visits: 0,
        errorVisits: 0,
        endpoints: [],
      };
      groups.set(groupKey, group);
    }
    group.visits += endpoint.visits;
    group.errorVisits += endpoint.errorVisits;
    group.endpoints.push(endpoint);
  }

  const groupList = [...groups.values()]
    .map((group) => ({ ...group, endpoints: group.endpoints.sort((a, b) => b.visits - a.visits) }))
    // The application's own groups first, then the other origins, each by how much they were used.
    .sort((a, b) => Number(Boolean(a.origin)) - Number(Boolean(b.origin)) || b.visits - a.visits);

  return {
    groups: groupList,
    totalEndpoints: endpoints.size,
    totalVisits: hits.length,
    totalErrorVisits: [...endpoints.values()].reduce((total, endpoint) => total + endpoint.errorVisits, 0),
  };
}
