import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { HostAgent } from '../../src/mcp/host-agent.js';
import { isPublicAddress, PublicNetworkProxy } from '../../src/mcp/public-network.js';
import { readServerSettings } from '../../src/mcp/settings.js';

test('only addresses of the public internet count as public', () => {
  for (const address of ['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  const inside = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0'];
  const insideV6 = ['::1', '::', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::'];
  for (const address of [...inside, ...insideV6, 'not-an-address']) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('the server settings need a list of sites and refuse what is not an origin', () => {
  assert.throws(() => readServerSettings({}), /APPWALK_SITES is not set/);
  assert.throws(() => readServerSettings({ APPWALK_SITES: 'https://shop.test/cart' }), /is not an origin/);
  assert.throws(() => readServerSettings({ APPWALK_SITES: 'https://a.test', PORT: '0' }), /PORT must be/);
  const settings = readServerSettings({
    APPWALK_SITES: 'https://a.test, https://b.test:443/',
    RAILWAY_PUBLIC_DOMAIN: 'walk.up.railway.app',
  });
  assert.deepEqual([...settings.sites], ['https://a.test', 'https://b.test']);
  assert.equal(settings.publicUrl, 'https://walk.up.railway.app');
});

test('the host is briefed once and answers one question at a time', async () => {
  const agent = new HostAgent(() => undefined);
  const params = { systemPrompt: 'You are Noah.', tools: [], initialInput: 'Page one' };
  const first = agent.start(params);
  assert.match(agent.pendingQuestion!, /You are Noah\.[\s\S]*Page one/);
  agent.act('click', { locator: 'text="Buy"' });
  assert.throws(() => agent.act('click', {}), /still running/);
  assert.deepEqual(await first, {
    type: 'tool_call',
    toolCall: { id: 'host-1', name: 'click', input: { locator: 'text="Buy"' } },
  });
  void agent.start({ ...params, initialInput: 'Page two' });
  assert.equal(agent.pendingQuestion, 'Page two');
});

test('a cancelled run stops waiting for its host', async () => {
  const agent = new HostAgent(() => undefined);
  const cancellation = new AbortController();
  const turn = agent.start({ systemPrompt: '', tools: [], initialInput: 'Page', signal: cancellation.signal });
  cancellation.abort(new Error('stopped'));
  await assert.rejects(turn, /stopped/);
  assert.equal(agent.pendingQuestion, undefined);
});

test('the proxy tunnels to an address the rule allows and refuses any other', async () => {
  const target = createServer((_request, response) => response.end('reached'));
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  const { port } = target.address() as AddressInfo;
  const connectThrough = async (proxy: PublicNetworkProxy) => {
    const address = new URL(await proxy.listen());
    const tunnel = request({
      host: address.hostname,
      port: address.port,
      method: 'CONNECT',
      path: `localhost:${port}`,
    });
    tunnel.end();
    return new Promise<{ status: number | undefined; answer: string }>((resolve, reject) => {
      tunnel.on('error', reject);
      tunnel.on('connect', (response, socket) => {
        if (response.statusCode !== 200) return resolve({ status: response.statusCode, answer: '' });
        socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
        let answer = '';
        socket.on('data', (chunk: Buffer) => (answer += chunk.toString()));
        socket.on('end', () => resolve({ status: 200, answer }));
      });
    });
  };
  const open = new PublicNetworkProxy(() => true);
  const strict = new PublicNetworkProxy();
  try {
    assert.match((await connectThrough(open)).answer, /reached/);
    assert.equal((await connectThrough(strict)).status, 403);
  } finally {
    await Promise.all([open.close(), strict.close()]);
    target.closeAllConnections();
    target.close();
  }
});
