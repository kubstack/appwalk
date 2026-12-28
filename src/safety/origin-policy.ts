/**
 * Where the agent, and the tests generated from what it did, may send a request it chose itself (`navigate`,
 * `apiRequest`): the application's own origin, plus origins the user allowed. A page can carry text that talks
 * the agent into reaching another server, and a discovery directory is a file anyone may have edited; neither
 * should be able to point a run, or a test that runs in CI, at an address the user never named. What the page itself
 * loads or links to (a click, a redirect, a CDN) is not covered: that is the application's behaviour, and
 * single sign-on and payment pages depend on it.
 */

export interface OriginPolicy {
  /** Every origin a chosen URL may have: the application's own and the ones the user allowed. */
  readonly allowed: ReadonlySet<string>;
}

/**
 * The origin written the way a browser reports it (`https://api.example.com`, a port only when it is not the
 * scheme's default). The one place an allowed origin is checked, whether it came from the command line or the config.
 */
export function normalizeOrigin(value: string): string {
  const invalid = new Error(
    `"${value}" is not an origin. Write a scheme and host, with a port when it is not the default and no path, for example https://api.example.com.`,
  );
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalid;
  }
  const bare = parsed.pathname === '/' && !parsed.username && !parsed.password && !/[?#]/.test(value);
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !bare) throw invalid;
  return parsed.origin;
}

export function createOriginPolicy(targetUrl: string, allowOrigins: readonly string[] = []): OriginPolicy {
  const target = new URL(targetUrl).origin;
  return { allowed: new Set([target, ...allowOrigins.map(normalizeOrigin)]) };
}

/** Whether the browser may load `url` under a policy for loading. A WebSocket belongs to the site of its host, and an
 * address inside the page itself (`data:`, `blob:`) reaches no site at all. */
export function mayLoadFrom(policy: OriginPolicy, url: string): boolean {
  if (!/^(?:https?|wss?):/i.test(url)) return true;
  return policy.allowed.has(new URL(url.replace(/^ws/i, 'http')).origin);
}

/** Throws when `url` is outside the policy; a policy of `undefined` is no restriction (a caller that has none). */
export function assertOriginAllowed(policy: OriginPolicy | undefined, url: string, action: string): void {
  if (!policy) return;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    throw new Error(`${action}: "${url}" is not an absolute URL.`);
  }
  if (policy.allowed.has(origin)) return;
  throw new Error(
    `${action}: ${origin} is outside the allowed origins (${[...policy.allowed].join(', ')}). Allow another origin with --allow-origin or safety.allowOrigins.`,
  );
}
