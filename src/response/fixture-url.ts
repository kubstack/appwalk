import { REDACTED_VALUE, SENSITIVE_QUERY } from '../security/redaction.js';

/**
 * Canonical form of a request URL, used to match a request against a captured fixture.
 *
 * A captured URL went through the redactor (a sensitive query value became `[REDACTED]` and the query was
 * re-encoded), while the URL of a live request did not. Both sides are reduced to the same form here: no
 * fragment, sensitive query values blanked, the query serialized one way. The generated `fixtures.ts`
 * carries a copy of this logic (`GENERATED_FIXTURES_HELPER`); a test runs both on the same URLs.
 */
export function canonicalFixtureUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    for (const name of new Set(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY.test(name)) parsed.searchParams.set(name, REDACTED_VALUE);
    }
    if (parsed.search) parsed.search = parsed.searchParams.toString();
    return parsed.toString();
  } catch {
    return url;
  }
}
