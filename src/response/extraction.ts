import type { EvidenceEntry } from '../evidence/log.js';
import { defaultRedactor, type Redactor } from '../security/redaction.js';
import { canonicalFixtureUrl } from './fixture-url.js';
import { jsonClone, type ResponseFixture } from './types.js';

function fromOrigins(url: string, origins: ReadonlySet<string>): boolean {
  try {
    return origins.has(new URL(url).origin);
  } catch {
    return false;
  }
}

function isAuthenticationEndpoint(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return /(^|\/)(auth|login|logout|refresh|token)(\/|$)/.test(pathname);
  } catch {
    return false;
  }
}

/**
 * Extracts bounded, replayable JSON responses observed during a flow. Only the application's responses are taken: those
 * from `origins`, the application's own and the ones the run allows (a sibling API), never another site's.
 */
export function extractResponseFixtures(
  entries: EvidenceEntry[],
  origins: ReadonlySet<string>,
  maxFixtureBytes?: number,
  redactor: Redactor = defaultRedactor,
): ResponseFixture[] {
  const fixtures: ResponseFixture[] = [];
  const occurrences = new Map<string, number>();
  for (const entry of entries) {
    for (const response of entry.network) {
      // The occurrence is the position among everything the app received for this request, captured or not,
      // so replay can tell which request a response belongs to when an earlier one was left out.
      const countKey = `${response.method} ${canonicalFixtureUrl(response.url)}`;
      const occurrence = (occurrences.get(countKey) ?? 0) + 1;
      occurrences.set(countKey, occurrence);
      if (response.status === undefined || response.status < 200 || response.status >= 400) continue;
      if (response.body === undefined || !fromOrigins(response.url, origins)) continue;
      // Authentication responses can contain bearer tokens or session material. They are
      // never needed to replay an already authenticated flow and must not enter generated code.
      if (isAuthenticationEndpoint(response.url) || redactor.hasSensitiveData(response.body)) continue;
      let serialized: string;
      try {
        serialized = JSON.stringify(response.body);
      } catch {
        continue;
      }
      if (maxFixtureBytes !== undefined && serialized.length > maxFixtureBytes) continue;
      fixtures.push({
        method: response.method,
        url: response.url,
        occurrence,
        status: response.status,
        body: jsonClone(redactor.redact(response.body)),
      });
    }
  }
  return fixtures;
}
