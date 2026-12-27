import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHttpServer } from '../../src/mcp/http-server.js';
import { PublicNetworkProxy } from '../../src/mcp/public-network.js';
import { WalkRegistry } from '../../src/mcp/walk-registry.js';
import { listen } from './scripted-model.js';

interface Setup {
  site: string;
  /** Another service on the same machine, which a walk must not reach. */
  internal: { url: string; requests: string[] };
  /** One tool call over a connection of its own, as a chat application makes them. */
  call: (tool: string, input: Record<string, unknown>) => Promise<{ text: string; failed: boolean }>;
}

async function withServer(use: (setup: Setup) => Promise<void>, idleMs = 60_000): Promise<void> {
  const outputRoot = mkdtempSync(join(tmpdir(), 'appwalk-mcp-'));
  const requests: string[] = [];
  const internalServer = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.end('<h1>Internal</h1>');
  });
  const internalUrl = `http://127.0.0.1:${await listen(internalServer)}/`;
  const app = createServer((request, response) => {
    if (request.url === '/away') return void response.writeHead(302, { location: internalUrl }).end();
    response.setHeader('content-type', 'text/html');
    response.end(
      request.url === '/order'
        ? '<main><h1>Order 1</h1><p role="status">Paid</p></main>'
        : `<main><h1>Orders</h1><a href="/order">Open order</a><a href="${internalUrl}">Direct</a><a href="/away">Redirect</a></main>`,
    );
  });
  const appPort = await listen(app);
  const site = `http://127.0.0.1:${appPort}`;
  // The test site is on this machine too, so it is the one address let through.
  const proxy = new PublicNetworkProxy((_address, port) => port === appPort);
  const walks = new WalkRegistry({ outputRoot, proxyServer: await proxy.listen(), idleMs }, 1);
  const settings = { walks, sites: new Set([site]), reportUrl: (id: string) => `${endpoint}/reports/${id}` };
  const server = createHttpServer(settings);
  const endpoint = `http://127.0.0.1:${await listen(server)}`;
  const call: Setup['call'] = async (tool, input) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${endpoint}/mcp`)));
    try {
      const result = await client.callTool({ name: tool, arguments: input });
      const content = result.content as Array<{ text: string }>;
      return { text: content.map(({ text }) => text).join('\n'), failed: result.isError === true };
    } finally {
      await client.close();
    }
  };
  try {
    await use({ site, internal: { url: internalUrl, requests }, call });
  } finally {
    walks.cancelAll();
    for (const each of [server, app, internalServer] satisfies Server[]) {
      each.closeAllConnections();
      each.close();
    }
    await proxy.close();
    rmSync(outputRoot, { recursive: true, force: true });
  }
}

const idOf = (text: string) => /walkId: (\S+)/.exec(text)![1]!;

test('a host drives a walk to a replayed flow, a test and a report', async () => {
  await withServer(async ({ site, call }) => {
    const started = await call('start_walk', { url: `${site}/`, persona: 'noah', goal: 'Look at an order' });
    assert.match(started.text, /Look at an order[\s\S]*- flowComplete:[\s\S]*Open order/);
    const walkId = idOf(started.text);
    const act = (action: string, input: Record<string, unknown>) => call('act', { walkId, action, input });

    const busy = await call('start_walk', { url: `${site}/`, persona: 'noah' });
    assert.equal(busy.failed, true, 'only one walk holds a browser');

    const opened = await act('click', { locator: 'role=link[name="Open order"]' });
    assert.match(opened.text, /Order 1/);
    assert.equal((await call('get_walk', { walkId })).text, opened.text, 'a lost answer can be read again');
    const check = { expectationIndex: 1, assertion: 'containsText', locator: 'role=status', value: 'Paid' };
    assert.match((await act('verifyExpectation', check)).text, /Expectation 1: met/);
    await act('flowComplete', { title: 'Open an order', summary: 'Opened an order.', outcome: 'as_expected' });

    const result = await call('finish_walk', { walkId });
    assert.match(result.text, /Flows found: 1, confirmed by replay: 1, tests generated: 1/);
    const report = await fetch(/Report: (\S+)/.exec(result.text)![1]!);
    assert.equal(report.status, 200);
    assert.match(await report.text(), /Open an order/);
    assert.equal((await act('reload', {})).failed, true, 'a finished walk takes no more actions');
  });
});

test('a walk reaches neither a site that is not listed nor a service beside the server', async () => {
  await withServer(async ({ site, internal, call }) => {
    const other = await call('start_walk', { url: internal.url, persona: 'noah' });
    assert.match(other.text, /may not be walked/);

    const walkId = idOf((await call('start_walk', { url: `${site}/`, persona: 'noah' })).text);
    for (const name of ['Direct', 'Redirect']) {
      const followed = await call('act', { walkId, action: 'click', input: { locator: `role=link[name="${name}"]` } });
      assert.match(followed.text, /Not reachable from this server/);
      await call('act', { walkId, action: 'navigate', input: { url: `${site}/` } });
    }
    await call('act', { walkId, action: 'apiRequest', input: { method: 'GET', url: `${site}/away` } });
    assert.deepEqual(internal.requests, []);
  });
});

test('a walk its host has left ends by itself', async () => {
  await withServer(async ({ site, call }) => {
    const walkId = idOf((await call('start_walk', { url: `${site}/`, persona: 'noah' })).text);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.match((await call('get_walk', { walkId })).text, /The walk is over/);
  }, 300);
});
