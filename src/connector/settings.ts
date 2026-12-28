import { normalizeOrigin } from '../safety/origin-policy.js';
import { readSiteProfiles } from './site-profiles.js';
import { parseHost, type SitePolicy } from './site-policy.js';
import type { WalkSettings } from './walk-settings.js';

export interface ServerSettings {
  port: number;
  /** Where the server is reached from outside, without a trailing slash. */
  publicUrl: string;
  policy: SitePolicy;
  profiles: ReadonlyMap<string, WalkSettings>;
  outputRoot: string;
  maxActiveWalks: number;
  idleMs: number;
  /** The address to listen on. Without one, every address of the machine. */
  host: string | undefined;
  /** The way out for the browsers in a closed environment that has its own. Without one, the server only lets them
   * reach public addresses. */
  proxy: string | undefined;
  browserPath: string | undefined;
  browserArgs: string[] | undefined;
  /** The page that tells the owner of a visited site what Appwalk is. */
  aboutUrl: string;
  /** Where the owner of a visited site can write to. */
  contact: string | undefined;
}

export function readServerSettings(env: NodeJS.ProcessEnv): ServerSettings {
  const port = wholeNumber(env, 'PORT', 3000);
  // Railway sets the domain it gave the service.
  const publicUrl =
    env.APPWALK_PUBLIC_URL ||
    (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`);
  const reachedAt = publicUrl.replace(/\/+$/, '');
  const policy = readSitePolicy(env);
  return {
    port,
    publicUrl: reachedAt,
    aboutUrl: env.APPWALK_ABOUT_URL || `${reachedAt}/about`,
    policy,
    profiles: env.APPWALK_PROFILES ? readSiteProfiles(env.APPWALK_PROFILES, policy) : new Map(),
    outputRoot: env.APPWALK_OUTPUT || './appwalk-output',
    maxActiveWalks: wholeNumber(env, 'APPWALK_MAX_ACTIVE_WALKS', 3),
    idleMs: wholeNumber(env, 'APPWALK_IDLE_MINUTES', 10) * 60_000,
    contact: env.APPWALK_CONTACT || undefined,
    host: env.HOST || undefined,
    proxy: env.APPWALK_PROXY || undefined,
    browserPath: env.APPWALK_BROWSER || undefined,
    browserArgs: env.APPWALK_BROWSER_ARGS?.split(' ').filter(Boolean),
  };
}

function readSitePolicy(env: NodeJS.ProcessEnv): SitePolicy {
  const listed = entries(env.APPWALK_SITES);
  if (listed.length === 0) {
    throw new Error(
      'APPWALK_SITES is not set. List the sites that may be walked, such as https://shop.example.com, or write * for any public site.',
    );
  }
  const sites = listed.join() === '*' ? 'any' : new Set(listed.map(normalizeOrigin));
  const blockedHosts = new Set(entries(env.APPWALK_BLOCKED_SITES).map(parseHost));
  const writable = entries(env.APPWALK_WRITABLE_SITES);
  if (sites === 'any' && writable.join() === '*') return { sites, writableSites: 'any', blockedHosts };
  const writableSites = new Set(writable.map(normalizeOrigin));
  const unlisted = [...writableSites].find((site) => sites !== 'any' && !sites.has(site));
  if (unlisted) throw new Error(`APPWALK_WRITABLE_SITES names ${unlisted}, which is not in APPWALK_SITES.`);
  return { sites, writableSites, blockedHosts };
}

function entries(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

function wholeNumber(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a whole number above zero, got "${raw}".`);
  return Number(raw);
}
