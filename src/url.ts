const WEB_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Why a value cannot be used as a web URL, or `undefined` when it can: an absolute http(s) URL that carries no
 * username or password. A password inside a URL would be written, as part of the address, into every log,
 * report, manifest and generated test, so no part of Appwalk accepts one; a login belongs in `auth` or an account.
 */
export function webUrlProblem(value: unknown): string | undefined {
  const invalid = 'must be a valid absolute http or https URL';
  if (typeof value !== 'string' || value.trim().length === 0) return invalid;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalid;
  }
  if (!WEB_PROTOCOLS.has(parsed.protocol) || parsed.hostname.length === 0) return invalid;
  if (parsed.username !== '' || parsed.password !== '') {
    return 'must not contain a username or password; use the login options, an account or a storage state instead';
  }
  return undefined;
}

/** Returns true only for absolute web URLs that Playwright can navigate to and that carry no credentials. */
export function isValidWebUrl(value: unknown): value is string {
  return webUrlProblem(value) === undefined;
}

export function assertValidWebUrl(value: unknown, label = 'URL'): asserts value is string {
  const problem = webUrlProblem(value);
  if (problem) throw new Error(`${label} ${problem}.`);
}

// Reserved same-origin paths a hosting/CDN provider injects into every site it fronts — a RUM
// beacon, a bot-challenge endpoint, whatever — regardless of what the application itself defines.
// Same-origin filtering alone (see `isFlowRequest`) can't catch these: the
// provider serves them from the app's own origin on purpose. One entry per provider actually
// observed doing this on a real target; add another pattern here rather than guessing ahead of
// evidence which of the many other hosting providers might do the same.
const INFRASTRUCTURE_URL_PATTERNS: RegExp[] = [
  /^\/cdn-cgi\//i, // Cloudflare's reserved path (RUM analytics, speculation-rules pings, bot challenge).
  /^\/favicon\.ico$/i, // Requested by the browser itself on every origin; a 404 here is not an application decision.
];

/** True for same-origin infrastructure traffic that isn't part of the target application itself —
 * worth excluding from coverage, findings evidence, and safety-block summaries alike, since it
 * would otherwise inflate all three with noise no application decision ever produced. */
export function isInfrastructureUrl(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    return INFRASTRUCTURE_URL_PATTERNS.some((pattern) => pattern.test(pathname));
  } catch {
    return false;
  }
}
