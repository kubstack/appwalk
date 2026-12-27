import { normalizeOrigin } from '../safety/origin-policy.js';

export interface ServerSettings {
  port: number;
  /** Where the server is reached from outside, without a trailing slash. */
  publicUrl: string;
  sites: ReadonlySet<string>;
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
  const sites = (env.APPWALK_SITES ?? '')
    .split(',')
    .map((site) => site.trim())
    .filter((site) => site !== '');
  if (sites.length === 0) {
    throw new Error('APPWALK_SITES is not set. List the sites that may be walked, such as https://shop.example.com.');
  }
  return {
    port,
    publicUrl: publicUrl.replace(/\/+$/, ''),
    sites: new Set(sites.map(normalizeOrigin)),
    outputRoot: env.APPWALK_OUTPUT || './appwalk-output',
    maxActiveWalks: wholeNumber(env, 'APPWALK_MAX_ACTIVE_WALKS', 1),
    idleMs: wholeNumber(env, 'APPWALK_IDLE_MINUTES', 10) * 60_000,
  };
}

function wholeNumber(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a whole number above zero, got "${raw}".`);
  return Number(raw);
}
