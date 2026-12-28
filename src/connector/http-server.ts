import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { appLogger } from '../logging/app-logger.js';
import { logError } from '../logging/logger.js';
import { aboutPage } from './about-page.js';
import { createConnector, type ToolSettings } from './tools.js';

/** The second is where clients of the Model Context Protocol look by convention. */
const ENDPOINTS = new Set(['/connector', '/mcp']);
const MAX_BODY_BYTES = 1_000_000;

const REPORT_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  // The report is one self-contained file that quotes the walked site, so nothing in it may load or send anything.
  'content-security-policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
};

export interface HttpSettings extends ToolSettings {
  /** Where the owner of a visited site can write to. */
  contact?: string | undefined;
}

/** The endpoint for the calls of Claude, the reports of its walks, a page for the owners of visited sites and a health
 * check. A report is found only by its random id. */
export function createHttpServer(settings: HttpSettings): Server {
  const respond = async (request: IncomingMessage, response: ServerResponse) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname === '/health') return void response.writeHead(200).end('ok');
    if (pathname === '/about') {
      return void response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(aboutPage(settings.contact));
    }
    if (ENDPOINTS.has(pathname)) return answerCall(request, response, settings);
    const reportOf = /^\/reports\/([\w-]+)$/.exec(pathname)?.[1];
    const report = reportOf && settings.walks.get(reportOf)?.reportHtml();
    if (report) return void response.writeHead(200, REPORT_HEADERS).end(report);
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  };
  return createServer((request, response) => {
    respond(request, response).catch((error: unknown) => {
      appLogger.error(`Request failed: ${logError(error)}`);
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    });
  });
}

/** Each request stands alone: a walk is found by its id, not by a session, so a client may reconnect at any time. */
async function answerCall(request: IncomingMessage, response: ServerResponse, settings: ToolSettings): Promise<void> {
  if (request.method !== 'POST') return void response.writeHead(405, { allow: 'POST' }).end();
  const body = await readJson(request);
  if (body === undefined) return void response.writeHead(400).end();
  const server = createConnector(settings);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  response.on('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(request, response, body);
}

/** The body as JSON, or undefined when it is too large or is not JSON. */
async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}
