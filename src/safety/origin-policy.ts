import { getDomain } from 'tldts';

/**
 * Where the agent, and the tests generated from what it did, may send a request it chose itself (`navigate`,
 * `apiRequest`): the application's own origin, plus origins the user allowed. A page can carry text that talks
 * the agent into reaching another server, and a discovery directory is a file anyone may have edited; neither
 * should be able to point a run, or a test that runs in CI, at an address the user never named. What the page itself
 * loads or links to (a click, a redirect, a CDN) is not covered: that is the application's behaviour, and
 * single sign-on and payment pages depend on it. Once such a page belongs to another site, the agent may read it and
 * click there, but nothing is entered on it: not the user's password, and nothing the agent types or uploads.
 */

export interface OriginPolicy {
  /** Every origin a chosen URL may have: the application's own and the ones the user allowed. */
  readonly allowed: ReadonlySet<string>;
  /** Where something may be entered: hosts, `*.` standing for all their subdomains, and the origins the user allowed. */
  readonly entryPlaces: readonly string[];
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

/** `loginUrl` is the page the user gave for signing in, so its site may be given the login as well. */
export function createOriginPolicy(
  targetUrl: string,
  allowOrigins: readonly string[] = [],
  loginUrl?: string,
): OriginPolicy {
  const target = new URL(targetUrl).origin;
  const others = allowOrigins.map(normalizeOrigin);
  const sites = [targetUrl, ...(loginUrl ? [loginUrl] : [])].flatMap(hostsOfSite);
  return { allowed: new Set([target, ...others]), entryPlaces: [...new Set([...sites, ...others])] };
}

/**
 * The hosts of the site an address belongs to: `login.example.com` and `app.example.com` are one site. Under a host
 * that gives its customers names of their own, such as `github.io`, each name is a site of its own, which only the
 * public suffix list tells.
 */
function hostsOfSite(url: string): string[] {
  const { hostname } = new URL(url);
  const domain = getDomain(hostname, { allowPrivateDomains: true });
  return domain ? [domain, `*.${domain}`] : [hostname];
}

/** A generated test decides the same way (`codegen/templates/auth-template.ts`): keep both in step. */
function mayEnterAt(url: URL, places: readonly string[]): boolean {
  return places.some((place) =>
    place.startsWith('*.') ? url.hostname.endsWith(place.slice(1)) : [url.hostname, url.origin].includes(place),
  );
}

/** Whether an address belongs to another site than the application, the one it signs in at and the origins the user
 * allowed. A page without an address on the web, such as a window that the application writes itself, belongs to the
 * application. */
export function isForeignSite(policy: OriginPolicy | undefined, url: string): boolean {
  if (!policy || !URL.canParse(url)) return false;
  const { origin } = new URL(url);
  return origin !== 'null' && !mayEnterAt(new URL(origin), policy.entryPlaces);
}

/** Throws when the page at `pageUrl` belongs to a site where nothing may be entered. */
export function assertEntryAllowed(policy: OriginPolicy | undefined, pageUrl: string, what: string): void {
  if (!isForeignSite(policy, pageUrl)) return;
  const { origin } = new URL(pageUrl);
  throw new Error(
    `${what}: this page is at ${origin}, which is another site than the application, so nothing was entered. If it belongs to the application, allow it with --allow-origin ${origin} or safety.allowOrigins.`,
  );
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
