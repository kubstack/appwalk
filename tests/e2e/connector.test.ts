import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHttpServer } from '../../src/connector/http-server.js';
import { PublicNetworkProxy } from '../../src/connector/public-network.js';
import { SiteProfilesInMemory } from '../../src/connector/site-profiles.js';
import { WalkPlans } from '../../src/connector/walk-plans.js';
import { WalkRegistry } from '../../src/connector/walk-registry.js';
import { listen } from './scripted-model.js';

const USER_AGENT_NOTE = 'Appwalk/test (+https://walk.test/about)';

interface Setup {
  site: string;
  /** The addresses of the site that received data. */
  writes: string[];
  /** The user agents that visited it. */
  visitors: Set<string>;
  /** Where the server itself is. */
  server: string;
  /** Another service on the same machine, which a walk must not reach. */
  internal: { url: string; requests: string[] };
  /** One tool call over a connection of its own, as a chat application makes them. */
  call: (tool: string, input: Record<string, unknown>) => Promise<{ text: string; failed: boolean }>;
}

async function withServer(use: (setup: Setup) => Promise<void>, idleMs = 60_000): Promise<void> {
  const outputRoot = mkdtempSync(join(tmpdir(), 'appwalk-connector-'));
  const requests: string[] = [];
  const writes: string[] = [];
  const visitors = new Set<string>();
  const internalServer = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.end('<h1>Internal</h1>');
  });
  const internalUrl = `http://127.0.0.1:${await listen(internalServer)}/`;
  const app = createServer((request, response) => {
    visitors.add(request.headers['user-agent'] ?? '');
    if (request.method === 'POST') writes.push(request.url ?? '');
    if (request.url === '/away') return void response.writeHead(302, { location: internalUrl }).end();
    response.setHeader('content-type', 'text/html');
    response.end(
      request.url === '/order'
        ? '<main><h1>Order 1</h1><p role="status">Paid</p></main>'
        : `<main><h1>Orders</h1><a href="/order">Open order</a><a href="${internalUrl}">Direct</a><a href="/away">Redirect</a><form method="post" action="/cart"><button>Add</button></form></main>`,
    );
  });
  const appPort = await listen(app);
  const site = `http://127.0.0.1:${appPort}`;
  // The test site is on this machine too, so it is the one address let through.
  const proxy = new PublicNetworkProxy((_address, port) => port === appPort);
  const setup = {
    outputRoot,
    proxyServer: await proxy.listen(),
    idleMs,
    writableOrigins: new Set([site]),
    userAgentNote: USER_AGENT_NOTE,
  };
  const walks = new WalkRegistry(setup, 2);
  const settings = {
    walks,
    plans: new WalkPlans(),
    profiles: new SiteProfilesInMemory(),
    policy: {
      sites: new Set([site, site.replace('127.0.0.1', 'localhost'), site.replace('127.0.0.1', '127.0.0.2')]),
      writableSites: new Set([site]),
      blockedHosts: new Set<string>(),
    },
    reportUrl: (id: string) => `${endpoint}/reports/${id}`,
  };
  const server = createHttpServer(settings);
  const endpoint = `http://127.0.0.1:${await listen(server)}`;
  const call: Setup['call'] = async (tool, input) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${endpoint}/connector`)));
    try {
      const result = await client.callTool({ name: tool, arguments: input });
      const content = result.content as Array<{ type: string; text?: string }>;
      return { text: content.map(({ type, text }) => text ?? `[${type}]`).join('\n'), failed: result.isError === true };
    } finally {
      await client.close();
    }
  };
  try {
    await use({ site, writes, visitors, server: endpoint, internal: { url: internalUrl, requests }, call });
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

const idIn = (text: string, name: string) => new RegExp(`${name}: (\\S+)`).exec(text)![1]!;

async function start(call: Setup['call'], settings: Record<string, unknown>) {
  const prepared = await call('prepare_walk', { settings });
  assert.equal(prepared.failed, false, prepared.text);
  const started = await call('start_walk', { setupId: idIn(prepared.text, 'setupId') });
  assert.equal(started.failed, false, started.text);
  const walkId = idIn(started.text, 'walkId');
  const act = (action: string, input: Record<string, unknown>) => call('act', { walkId, action, input });
  return { prepared, started, walkId, act };
}

const openOrder = { locator: 'role=link[name="Open order"]' };
const paid = { expectationIndex: 1, assertion: 'containsText', locator: 'role=status', value: 'Paid' };
const asExpected = { title: 'Open an order', summary: 'Opened an order.', outcome: 'as_expected' };

test('a host prepares a walk, drives it and gets the result, the report and the tests', async () => {
  await withServer(async ({ site, call }) => {
    const settings = { url: `${site}/`, scope: 'Look at an order', runs: [{ persona: 'noah' }] };
    const { prepared, started, walkId, act } = await start(call, settings);
    assert.match(prepared.text, /Scope: Look at an order\n[\s\S]*Screenshots: off \(default\)/);
    assert.match(started.text, /Look at an order[\s\S]*- flowComplete:[\s\S]*Open order/);

    const busy = await call('start_walk', { setupId: idIn(prepared.text, 'setupId') });
    assert.match(busy.text, /a site is tested by one at a time/);

    const opened = await act('click', openOrder);
    assert.match(opened.text, /Order 1/);
    assert.equal((await call('get_walk', { walkId })).text, opened.text, 'a lost answer can be read again');
    const again = await call('get_walk', { walkId, full: true });
    assert.match(again.text, /- flowComplete:[\s\S]*Order 1/, 'and so can everything said before it');

    const checked = await act('verifyExpectation', paid);
    assert.match(checked.text, /The page is unchanged\.[\s\S]*Expectation 1: met/);
    await act('flowComplete', asExpected);

    const result = await call('finish_persona', { walkId });
    assert.match(result.text, /## Confirmed problems\nNone\.[\s\S]*Open an order: works, and worked again/);
    const report = await fetch(idIn(result.text, 'Report'));
    assert.equal(report.status, 200);
    assert.match(await report.text(), /Open an order/);
    const tests = (await call('get_tests', { walkId })).text;
    assert.match(tests, /File discovered\.spec\.ts:[\s\S]*toContainText/);
    assert.match(tests, /File consent\.ts:/, 'with every file the spec imports');
    assert.equal((await act('reload', {})).failed, true, 'a finished walk takes no more actions');
  });
});

test('personas take turns in one walk, and a problem comes with the steps that show it', async () => {
  await withServer(async ({ site, call }) => {
    const runs = [{ persona: 'noah' }, { persona: 'mia', scope: 'Orders on a phone' }];
    const { walkId, act } = await start(call, { url: `${site}/`, runs, screenshots: true });
    await act('click', openOrder);
    await act('verifyExpectation', paid);
    const problem = {
      title: 'Order',
      summary: 'No way back.',
      outcome: 'problem',
      problem: 'The order has no way back.',
    };
    await act('flowComplete', problem);

    const second = await call('finish_persona', { walkId });
    assert.match(second.text, /next one starts[\s\S]*Orders on a phone[\s\S]*Open order[\s\S]*\[image\]/);
    const stopped = await call('stop_walk', { walkId });
    assert.match(stopped.text, /to check by hand\n1\. The order has no way back\.\n\s+Found by: Noah, the Newcomer/);
    assert.match(stopped.text, /start at http:\S+\n\s+1\) Click role=link\[name="Open order"\]/);
    assert.match(stopped.text, /stopped before the end/);
  });
});

test('a persona that used up its actions ends by itself, and ending it again does not skip the next one', async () => {
  await withServer(async ({ site, call }) => {
    const runs = [{ persona: 'noah', maxSteps: 1 }, { persona: 'mia' }];
    const { walkId, act } = await start(call, { url: `${site}/`, runs });
    await act('click', openOrder);
    const next = await act('flowComplete', asExpected);
    assert.match(next.text, /next one starts/);

    const again = await call('finish_persona', { walkId });
    assert.equal(again.failed, true);
    assert.match(again.text, /has already ended by itself/);
    await act('click', openOrder);
    assert.match((await call('finish_persona', { walkId })).text, /The walk is over/);
  });
});

test('a site is changed only as far as the setup says', async () => {
  await withServer(async ({ site, writes, call }) => {
    const settings = { url: `${site}/`, runs: [{ persona: 'noah' }] };
    const add = { locator: 'role=button[name="Add"]' };
    const reading = await start(call, settings);
    await reading.act('click', add);
    await call('stop_walk', { walkId: reading.walkId });
    assert.deepEqual(writes, []);

    const writing = await start(call, { ...settings, safety: { allow: [`${site}/cart`] } });
    assert.match(writing.prepared.text, /only what is sent to http:\S+\/cart/);
    await writing.act('click', add);
    assert.deepEqual(writes, ['/cart']);
  });
});

test('a walk reaches neither a site that is not listed nor a service beside the server', async () => {
  await withServer(async ({ site, internal, call }) => {
    const runs = [{ persona: 'noah' }];
    const other = await call('prepare_walk', { settings: { url: internal.url, runs } });
    assert.match(other.text, /may not be tested/);

    const { act } = await start(call, { url: `${site}/`, runs });
    for (const name of ['Direct', 'Redirect']) {
      const followed = await act('click', { locator: `role=link[name="${name}"]` });
      assert.match(followed.text, /Not reachable from this server/);
      await act('navigate', { url: `${site}/` });
    }
    await act('apiRequest', { method: 'GET', url: `${site}/away` });
    assert.deepEqual(internal.requests, []);
  });
});

test('a walk its host has left ends by itself, whatever personas were still to come', async () => {
  await withServer(async ({ site, call }) => {
    const { walkId } = await start(call, { url: `${site}/`, runs: [{ persona: 'noah' }, { persona: 'wade' }] });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.match((await call('get_walk', { walkId })).text, /The walk is over/);
  }, 300);
});

test('walks of different sites run side by side until the server is full', async () => {
  await withServer(async ({ site, call }) => {
    const settings = (host: string) => ({
      url: `${site.replace('127.0.0.1', host)}/`,
      runs: [{ persona: 'noah' }],
    });
    const first = await start(call, settings('127.0.0.1'));
    const second = await start(call, settings('localhost'));
    const third = await call('prepare_walk', { settings: settings('127.0.0.2') });
    const refused = await call('start_walk', { setupId: idIn(third.text, 'setupId') });
    assert.match(refused.text, /full right now/);

    await first.act('click', openOrder);
    const other = await call('get_walk', { walkId: second.walkId, full: true });
    assert.match(other.text, /Open order/, 'one walk does not move the other');
    await call('stop_walk', { walkId: first.walkId });
    assert.equal((await call('start_walk', { setupId: idIn(third.text, 'setupId') })).failed, false);
  });
});

test('a visited site is told who came and where to complain', async () => {
  await withServer(async ({ site, visitors, server, call }) => {
    const { act } = await start(call, { url: `${site}/`, runs: [{ persona: 'mia' }] });
    await act('click', openOrder);
    assert.ok(visitors.size > 0);
    for (const visitor of visitors) assert.match(visitor, /Mobile.* Appwalk\/test \(\+https:\/\/walk\.test\/about\)$/);
    const about = await fetch(`${server}/about`);
    assert.match(await about.text(), /How to stop it[\s\S]*github\.com\/kubstack\/appwalk/);
  });
});

test('settings saved for a site are used for the next walk, and can be taken to the command line', async () => {
  await withServer(async ({ site, call }) => {
    const settings = { url: `${site}/`, scope: 'Orders', maxSteps: 7, runs: [{ persona: 'noah' }] };
    const prepared = await call('prepare_walk', { settings });
    const saved = await call('save_settings', { setupId: idIn(prepared.text, 'setupId') });
    assert.match(saved.text, /version: 1\n[\s\S]*maxSteps: 7/);
    assert.match((await call('guide', {})).text, /Settings are saved for: http/);
    const next = await call('prepare_walk', { settings: { url: `${site}/` } });
    assert.match(next.text, /Scope: Orders\n[\s\S]*persona: 7\n[\s\S]*Noah/);
    const fresh = await call('prepare_walk', { settings: { url: `${site}/` }, useSaved: false });
    assert.match(fresh.text, /Ask the user for:\n- runs/);
  });
});
