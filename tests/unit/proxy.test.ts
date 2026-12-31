import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { environmentProxy, goesThrough, isRefusedBy } from '../../src/chat/proxy.js';

const HTTPS_PROXY = 'http://127.0.0.1:8080';

test('only an environment with a proxy decides which sites are reached', () => {
  assert.equal(environmentProxy({}), undefined);
  assert.equal(environmentProxy({ https_proxy: HTTPS_PROXY })?.address.host, '127.0.0.1:8080');
});

test('the hosts an environment names, and this computer, are reached without the proxy', () => {
  const proxy = environmentProxy({ HTTPS_PROXY, NO_PROXY: 'intra.test, .corp.test,*.lab.test,10.0.0.0/8,fd00::/8' })!;
  const direct = ['intra.test', 'app.intra.test', 'a.corp.test', 'b.lab.test', '10.1.2.3:3001', '[fd00::1]'];
  for (const host of [...direct, 'localhost:3000', '127.0.0.1', '[::1]:3000']) {
    assert.equal(goesThrough(proxy, `http://${host}/`), false, host);
  }
  for (const host of ['shop.test', 'notintra.test', '11.1.2.3', '[fe80::1]']) {
    assert.equal(goesThrough(proxy, `http://${host}/`), true, host);
  }
  assert.equal(goesThrough(environmentProxy({ HTTPS_PROXY, NO_PROXY: '*' })!, 'https://shop.test'), false);
});

test('only a proxy that forbids the site refuses it, and it is asked for nothing but a connection', async () => {
  let status = 403;
  const asked: string[] = [];
  const server = createServer(() => assert.fail('a request reached the proxy'));
  server.on('connect', ({ url, headers }, socket) => {
    asked.push(`${url} ${headers['proxy-authorization'] ?? ''}`.trim());
    socket.end(`HTTP/1.1 ${status} Answer\r\n\r\n`);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  const refuses = (url: string) =>
    isRefusedBy(environmentProxy({ HTTPS_PROXY: `http://me:p%40ss@127.0.0.1:${port}` })!, url);
  try {
    assert.equal(await refuses('https://shop.test:8443/cart'), true);
    assert.equal(await refuses('http://shop.test:3000/'), true);
    const login = `Basic ${Buffer.from('me:p@ss').toString('base64')}`;
    assert.deepEqual(asked, [`shop.test:8443 ${login}`, `shop.test:443 ${login}`]);
    for (status of [200, 407, 502, 503]) assert.equal(await refuses('https://shop.test'), false, String(status));
  } finally {
    server.close();
  }
  assert.equal(await refuses('https://shop.test'), false, 'a proxy that is not there');
});
