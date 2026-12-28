import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { BlockList, connect, isIP, type AddressInfo, type Socket } from 'node:net';

const NOT_PUBLIC_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
];

const notPublicV4 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_V4) notPublicV4.addSubnet(network, prefix, 'ipv4');

// IPv6 is the other way round: one range is public. Inside it, 6to4 and Teredo addresses carry an IPv4 address that may
// be a private one.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const notPublicV6 = new BlockList();
notPublicV6.addSubnet('2001::', 32, 'ipv6');
notPublicV6.addSubnet('2001:db8::', 32, 'ipv6');
notPublicV6.addSubnet('2002::', 16, 'ipv6');

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !notPublicV4.check(address, 'ipv4');
  return isIP(address) === 6 && publicV6.check(address, 'ipv6') && !notPublicV6.check(address, 'ipv6');
}

export type AddressRule = (address: string, port: number) => boolean;

class RefusedAddress extends Error {}

/**
 * The only way out for the browsers of a hosted server. The pages they open are chosen by strangers, and a click, a
 * redirect or a script can point a browser anywhere, including at the services beside the server that trust its network.
 * Every connection is therefore made here: the name is resolved once, all its addresses have to be public, and the
 * connection goes to the address that was checked, so a name cannot change its answer in between.
 */
export class PublicNetworkProxy {
  private readonly server = createServer((request, response) => void this.forward(request, response));
  private readonly sockets = new Set<Socket>();

  constructor(
    private readonly allows: AddressRule = isPublicAddress,
    private readonly refusesHost: (hostname: string) => boolean = () => false,
  ) {
    this.server.on('connection', (socket) => this.trackSocket(socket));
    this.server.on('connect', (request: IncomingMessage, client: Socket, head: Buffer) => {
      void this.tunnel(request, client, head);
    });
  }

  /** Starts the proxy and returns its address. */
  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  private trackSocket(socket: Socket): void {
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
  }

  private async resolve(hostname: string, port: number): Promise<string> {
    const host = hostname.replace(/^\[|\]$/g, '');
    if (this.refusesHost(host)) throw new RefusedAddress(`${host} is a blocked site.`);
    const addresses = (await lookup(host, { all: true, order: 'ipv4first' })).map(({ address }) => address);
    if (addresses.length === 0 || !addresses.every((address) => this.allows(address, port))) {
      throw new RefusedAddress(`${host} is not a public address.`);
    }
    return addresses[0]!;
  }

  /** Plain HTTP: the browser sends the whole address in the request line. */
  private async forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const fail = (error: unknown) => {
      if (response.headersSent) response.destroy();
      else
        response.writeHead(statusFor(error), { 'content-type': 'text/plain' }).end('Not reachable from this server.');
    };
    try {
      const url = new URL(request.url ?? '');
      if (url.protocol !== 'http:') throw new RefusedAddress(`${url.protocol} is not forwarded.`);
      const port = Number(url.port || 80);
      const { 'proxy-connection': _connection, 'proxy-authorization': _authorization, ...headers } = request.headers;
      const upstream = httpRequest({
        host: await this.resolve(url.hostname, port),
        port,
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...headers, host: url.host },
        setHost: false,
      });
      upstream.on('response', (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
        answer.pipe(response);
        answer.on('error', fail);
      });
      upstream.on('error', fail);
      response.on('close', () => upstream.destroy());
      request.pipe(upstream);
    } catch (error) {
      fail(error);
    }
  }

  /** HTTPS and WebSockets: a connection whose content the proxy does not see. */
  private async tunnel(request: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    client.on('error', () => client.destroy());
    const refuse = (error: unknown) => client.end(`HTTP/1.1 ${statusFor(error)} Not reachable\r\n\r\n`);
    try {
      const target = new URL(`http://${request.url}`);
      const port = Number(target.port || 80);
      const upstream = connect({ host: await this.resolve(target.hostname, port), port });
      this.trackSocket(upstream);
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client).pipe(upstream);
      });
      upstream.on('error', (error) => (upstream.connecting ? refuse(error) : client.destroy()));
      client.on('close', () => upstream.destroy());
    } catch (error) {
      refuse(error);
    }
  }
}

function statusFor(error: unknown): number {
  return error instanceof RefusedAddress ? 403 : 502;
}
