import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { installDestructiveActionGuard, type BlockedRequest } from '../../../src/safety/guard.js';
import { Logger } from '../../../src/logging/logger.js';
import { listen } from '../scripted-model.js';
import { webSocketEchoServer } from './websocket-server.js';

// A WebSocket is not a request with a method, so the URL rules are what can keep a run away from one; its messages
// pass once the connection is allowed, and the run says so.

async function openSocket(page: import('playwright').Page, port: number, path: string): Promise<string> {
  return page.evaluate(
    ([socketPath, socketPort]) =>
      new Promise<string>((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${socketPort}${socketPath}`);
        socket.onopen = () => socket.send(`hello ${socketPath}`);
        socket.onmessage = (event) => resolve(`answered: ${event.data}`);
        socket.onclose = () => resolve('closed');
        setTimeout(() => resolve('timeout'), 3000);
      }),
    [path, port] as const,
  );
}

test('a WebSocket address under a block rule is refused, any other one passes and is reported once', async () => {
  const { server, received, connections } = webSocketEchoServer();
  const port = await listen(server);
  const warnings: string[] = [];
  const blocked: BlockedRequest[] = [];
  const logger = new Logger('quiet');
  logger.warn = (message: string) => warnings.push(message);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await installDestructiveActionGuard(context, {
      allowDestructive: false,
      config: { block: ['**/blocked-socket**'] },
      onBlocked: (request) => blocked.push(request),
      logger,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);

    assert.equal(await openSocket(page, port, '/blocked-socket'), 'closed');
    assert.equal(await openSocket(page, port, '/live'), 'answered: ack:hello /live');
    assert.equal(await openSocket(page, port, '/live'), 'answered: ack:hello /live');

    assert.deepEqual(connections, ['/live', '/live'], 'the blocked address never reached the server');
    assert.deepEqual(received, ['hello /live', 'hello /live']);
    assert.deepEqual(blocked, [
      { method: 'GET', url: `ws://127.0.0.1:${port}/blocked-socket`, reason: 'url', loads: 'websocket' },
    ]);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0]!, /\/live: its messages are not covered by method blocking/);
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

test('with destructive requests allowed and no rules nothing is routed and nothing is said', async () => {
  const { server, received } = webSocketEchoServer();
  const port = await listen(server);
  const warnings: string[] = [];
  const logger = new Logger('quiet');
  logger.warn = (message: string) => warnings.push(message);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await installDestructiveActionGuard(context, { allowDestructive: true, logger });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    assert.equal(await openSocket(page, port, '/live'), 'answered: ack:hello /live');
    assert.deepEqual(received, ['hello /live']);
    assert.deepEqual(warnings, []);
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

test('with destructive requests allowed a block rule still refuses its address, and an allowed one is not warned about', async () => {
  const { server, received } = webSocketEchoServer();
  const port = await listen(server);
  const warnings: string[] = [];
  const logger = new Logger('quiet');
  logger.warn = (message: string) => warnings.push(message);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await installDestructiveActionGuard(context, {
      allowDestructive: true,
      config: { block: ['**/blocked-socket**'] },
      logger,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    assert.equal(await openSocket(page, port, '/blocked-socket'), 'closed');
    assert.equal(await openSocket(page, port, '/live'), 'answered: ack:hello /live');
    assert.deepEqual(received, ['hello /live']);
    assert.deepEqual(warnings, []);
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

// A run opens a fresh context for every flow; the warning is about the address, so the run gives it once.
test('a WebSocket address is warned about once per run, however many flow contexts reach it', async () => {
  const { server } = webSocketEchoServer();
  const port = await listen(server);
  const warnings: string[] = [];
  const logger = new Logger('quiet');
  logger.warn = (message: string) => warnings.push(message);
  const runOptions = { allowDestructive: false, logger };
  const browser = await chromium.launch();
  try {
    for (let flow = 0; flow < 3; flow += 1) {
      const context = await browser.newContext();
      await installDestructiveActionGuard(context, runOptions);
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      assert.equal(await openSocket(page, port, '/live'), 'answered: ack:hello /live');
      await context.close();
    }
    assert.equal(warnings.length, 1, warnings.join('\n'));

    const otherRun = await browser.newContext();
    await installDestructiveActionGuard(otherRun, { allowDestructive: false, logger });
    const page = await otherRun.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await openSocket(page, port, '/live');
    assert.equal(warnings.length, 2, 'another run says it again');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});
