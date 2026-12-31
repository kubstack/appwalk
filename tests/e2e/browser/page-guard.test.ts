import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { BrowserTracker, createBrowserLifecycle } from '../../../src/execution/browser-lifecycle.js';
import {
  installDestructiveActionGuard,
  type BlockedRequest,
  type SafetyRequestOptions,
} from '../../../src/safety/guard.js';

const LEAVING = `
  navigator.sendBeacon('/beacon', 'x');
  fetch('/fetch', { method: 'POST', keepalive: true }).catch(() => {});
  fetch(new Request('/read', { keepalive: true })).catch(() => {});
  const request = new XMLHttpRequest();
  request.open('POST', '/xhr');
  request.send();
  new Image().src = '/image';`;

const reached: string[] = [];
const server = createServer((request, response) => {
  const { method, url } = request;
  if (url === '/' || url === '/next') {
    response.setHeader('content-type', 'text/html');
    const leaving = url === '/' ? `<script>addEventListener('pagehide', () => { ${LEAVING} })</script>` : '';
    return void response.end(`<a href="/next">Next</a>
      <form method="post" action="/save" target="_blank"><button>Save</button></form>${leaving}`);
  }
  if (url !== '/favicon.ico') reached.push(`${method} ${url}`);
  response.end('');
});
let browser: Browser;
let origin: string;

before(async () => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

async function guardedPage(options: Omit<SafetyRequestOptions, 'onBlocked'>) {
  reached.length = 0;
  const blocked: BlockedRequest[] = [];
  const safety = { ...options, onBlocked: (request: BlockedRequest) => void blocked.push(request) };
  const lifecycle = createBrowserLifecycle({ browserEngine: 'chromium', browsers: new BrowserTracker(), safety });
  const context = await lifecycle.createContext(browser);
  await installDestructiveActionGuard(context, safety);
  const page = await lifecycle.createPage(context);
  await page.goto(origin);
  return { page, context, blocked };
}

/** Gives a request that was sent the time to arrive. */
const arrive = (page: Page) => page.waitForTimeout(300);

test('what a page sends while it is left follows the same rules and is reported by the next page', async () => {
  const { page, context, blocked } = await guardedPage({ allowDestructive: false });
  await page.getByText('Next').click();
  await page.waitForURL('**/next');
  await arrive(page);
  assert.deepEqual(reached.sort(), ['GET /image', 'GET /read']);
  assert.deepEqual(blocked, [
    { method: 'POST', url: `${origin}/beacon`, reason: 'method' },
    { method: 'POST', url: `${origin}/fetch`, reason: 'method' },
    { method: 'POST', url: `${origin}/xhr`, reason: 'method' },
  ]);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0, 'nothing is left in the storage of the page');

  await page.reload();
  await arrive(page);
  assert.equal(blocked.length, 3, 'each is reported once');
  await context.close();
});

test('nothing is sent when the tab is closed', async () => {
  const { page, context } = await guardedPage({ allowDestructive: false });
  await page.close();
  await arrive(await context.newPage());
  assert.deepEqual(reached.sort(), ['GET /image', 'GET /read']);
  await context.close();
});

test('URL rules hold while a page is left, with destructive requests allowed too', async () => {
  const { page, context, blocked } = await guardedPage({
    allowDestructive: true,
    config: { block: ['**/beacon', '**/fetch', '**/read', '**/image'], allow: ['**/fetch'] },
  });
  await page.getByText('Next').click();
  await page.waitForURL('**/next');
  await arrive(page);
  // No rule names the last one, and the browser itself mostly drops it.
  assert.deepEqual(
    reached.filter((request) => request !== 'POST /xhr'),
    ['POST /fetch'],
  );
  assert.deepEqual(
    blocked.map(({ url, reason }) => [url, reason]),
    [
      [`${origin}/beacon`, 'url'],
      [`${origin}/read`, 'url'],
      [`${origin}/image`, 'url'],
    ],
  );
  await context.close();
});

test('workers shared by pages are offered only without rules', async () => {
  for (const allowDestructive of [false, true]) {
    const { page, context } = await guardedPage({ allowDestructive });
    assert.equal(await page.evaluate(() => 'SharedWorker' in window), allowDestructive);
    await context.close();
  }
});

test('a form that opens a new tab is stopped and reported like any other', async () => {
  const { page, context, blocked } = await guardedPage({ allowDestructive: false });
  await page.getByText('Save').click();
  await arrive(page);
  assert.deepEqual(reached, []);
  assert.deepEqual(blocked, [{ method: 'POST', url: `${origin}/save`, reason: 'method', loads: 'page' }]);
  await context.close();
});

test('a request on which the guard fails is not sent, and the page goes on', async () => {
  const { page, context } = await guardedPage({
    allowDestructive: false,
    config: {
      get block(): string[] {
        if (reached.length > 0) throw new Error('unexpected');
        return [];
      },
    },
  });
  reached.push('the guard fails from here on');
  assert.equal(await page.evaluate(() => fetch('/other').catch(() => 'not sent')), 'not sent');
  assert.equal(reached.length, 1);
  await context.close();
});
