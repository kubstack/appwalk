import { normalizeOrigin } from '../safety/origin-policy.js';
import { readSiteProfiles } from './site-profiles.js';
import type { SitePolicy, WalkSettings } from './walk-settings.js';

export interface ServerSettings {
  port: number;
  /** Where the server is reached from outside, without a trailing slash. */
  publicUrl: string;
  policy: SitePolicy;
  profiles: ReadonlyMap<string, WalkSettings>;
  outputRoot: string;
  maxActiveWalks: number;
  idleMs: number;
}

export function readServerSettings(env: NodeJS.ProcessEnv): ServerSettings {
  const port = wholeNumber(env, 'PORT', 3000);
  // Railway sets the domain it gave the service.
  const publicUrl =
    env.APPWALK_PUBLIC_URL ||
    (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`);
  const sites = origins(env.APPWALK_SITES);
  if (sites.length === 0) {
    throw new Error('APPWALK_SITES is not set. List the sites that may be walked, such as https://shop.example.com.');
  }
  const policy = { sites: new Set(sites), writableSites: new Set(origins(env.APPWALK_WRITABLE_SITES)) };
  const unlisted = [...policy.writableSites].find((site) => !policy.sites.has(site));
  if (unlisted) throw new Error(`APPWALK_WRITABLE_SITES names ${unlisted}, which is not in APPWALK_SITES.`);
  return {
    port,
    publicUrl: publicUrl.replace(/\/+$/, ''),
    policy,
    profiles: env.APPWALK_PROFILES ? readSiteProfiles(env.APPWALK_PROFILES, policy) : new Map(),
    outputRoot: env.APPWALK_OUTPUT || './appwalk-output',
    maxActiveWalks: wholeNumber(env, 'APPWALK_MAX_ACTIVE_WALKS', 1),
    idleMs: wholeNumber(env, 'APPWALK_IDLE_MINUTES', 10) * 60_000,
  };
}

function origins(list: string | undefined): string[] {
  const entries = (list ?? '').split(',').map((entry) => entry.trim());
  return entries.filter((entry) => entry !== '').map(normalizeOrigin);
}

function wholeNumber(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a whole number above zero, got "${raw}".`);
  return Number(raw);
}
