import { isIP } from 'node:net';
import { isPublicAddress } from './public-network.js';

/** Which sites a server may open, and which of them it may also change. */
export interface SitePolicy {
  /** The origins that may be tested, or `any` for every site of the public internet. */
  sites: ReadonlySet<string> | 'any';
  writableSites: ReadonlySet<string> | 'any';
  /** Hosts nobody may test, with everything below them. */
  blockedHosts: ReadonlySet<string>;
}

/** Whether a host is blocked itself or belongs to a blocked one. */
export function isBlockedHost(blocked: ReadonlySet<string>, hostname: string): boolean {
  const labels = plainHost(hostname).split('.');
  return labels.some((_label, index) => blocked.has(labels.slice(index).join('.')));
}

/** Reads a name such as `shop.example` the way a browser would, or throws when it is something else. */
export function parseHost(value: string): string {
  const url = URL.canParse(`https://${value}`) ? new URL(`https://${value}`) : undefined;
  if (!url || url.href !== `https://${url.hostname}/`) {
    throw new Error(`"${value}" is not a host. Write only the name, such as shop.example.`);
  }
  return plainHost(url.hostname);
}

/** Throws for the host of the conversation when this server may not test an origin. */
export function assertSiteAllowed({ sites, blockedHosts }: SitePolicy, origin: string): void {
  if (isBlockedHost(blockedHosts, new URL(origin).hostname)) {
    throw new Error(`${origin} may not be tested: it is on the list of sites Appwalk stays away from.`);
  }
  if (sites !== 'any') {
    if (sites.has(origin)) return;
    throw new Error(`${origin} may not be tested from this server. It may test: ${[...sites].join(', ')}.`);
  }
  if (isPrivateHost(new URL(origin).hostname)) {
    throw new Error(
      `${origin} cannot be reached from this server, only from the computer or network of the user. The command line of Appwalk can test it there.`,
    );
  }
}

/** Names and addresses that are private by themselves. What a name resolves to is checked with every connection. */
function isPrivateHost(hostname: string): boolean {
  const host = plainHost(hostname).replace(/^\[|\]$/g, '');
  return isIP(host) ? !isPublicAddress(host) : !host.includes('.') || /\.(localhost|local|internal)$/.test(host);
}

export function isWritableSite({ writableSites }: SitePolicy, origin: string): boolean {
  return writableSites === 'any' || writableSites.has(origin);
}

/** A name that ends with a dot is the same host. */
function plainHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '');
}
