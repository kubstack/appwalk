import { request as plainRequest } from 'node:http';
import { request as encryptedRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { urlToHttpOptions } from 'node:url';

const CONNECTS_WITHIN_MS = 10_000;
const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 };

/** The proxy through which the environment lets programs out, if it has one, and the hosts reached without it. */
export interface EnvironmentProxy {
  address: URL;
  /** Host names, the ends of host names (.example) and ranges of IP addresses. */
  bypass: string[];
}

export function environmentProxy(env: NodeJS.ProcessEnv = process.env): EnvironmentProxy | undefined {
  const address = env.HTTPS_PROXY || env.https_proxy;
  if (!address) return undefined;
  const listed = (env.NO_PROXY || env.no_proxy || '').split(',').map((entry) => entry.trim());
  return { address: new URL(address), bypass: [...listed.filter(Boolean), 'localhost', '127.0.0.1', '[::1]'] };
}

/** Whether the browser reaches this address through the proxy. */
export function goesThrough({ bypass }: EnvironmentProxy, url: string): boolean {
  const host = withoutBrackets(new URL(url).hostname);
  return !bypass.some((entry) => bypasses(entry, host));
}

function bypasses(entry: string, host: string): boolean {
  if (entry === '*') return true;
  const [network = '', bits] = entry.split('/');
  if (bits !== undefined) return isInRange(host, network, Number(bits));
  // A name also stands for what is below it. Not every browser reads it so, but then the address is only not asked for.
  const name = withoutBrackets(entry)
    .replace(/^\*?\./, '')
    .toLowerCase();
  return host === name || host.endsWith(`.${name}`);
}

function isInRange(host: string, network: string, bits: number): boolean {
  const version = isIP(network);
  const longest = version === 6 ? 128 : 32;
  if (version === 0 || isIP(host) !== version || !Number.isInteger(bits) || bits < 0 || bits > longest) return false;
  const family = version === 6 ? 'ipv6' : 'ipv4';
  const range = new BlockList();
  range.addSubnet(network, bits, family);
  return range.check(host, family);
}

const withoutBrackets = (host: string): string => host.replace(/^\[(.*)\]$/, '$1');

/**
 * Whether the proxy forbids this address. It is only asked for a connection, so the application gets no request. Any
 * other trouble, such as an application that is not running, is not a refusal and shows when the page is opened.
 */
export async function isRefusedBy({ address: proxy }: EnvironmentProxy, url: string): Promise<boolean> {
  const send = { 'http:': plainRequest, 'https:': encryptedRequest }[proxy.protocol];
  if (!send) return false;
  const { protocol, hostname, port } = new URL(url);
  // A proxy may allow connections of this kind only to the port for encrypted traffic, whichever host it is.
  const target = `${hostname}:${protocol === 'https:' && port ? port : DEFAULT_PORTS['https:']}`;
  const { username, password } = proxy;
  const login = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
  return new Promise((done) => {
    const request = send({
      hostname: urlToHttpOptions(proxy).hostname,
      port: proxy.port || DEFAULT_PORTS[proxy.protocol],
      method: 'CONNECT',
      path: target,
      headers: {
        host: target,
        ...(username ? { 'proxy-authorization': `Basic ${Buffer.from(login).toString('base64')}` } : {}),
      },
      agent: false,
      timeout: CONNECTS_WITHIN_MS,
    });
    request.on('connect', ({ statusCode }, socket) => {
      socket.destroy();
      done(statusCode === 403);
    });
    request.on('timeout', () => request.destroy(new Error('The proxy did not answer.')));
    request.on('error', () => done(false));
    request.end();
  });
}
