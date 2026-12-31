import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after } from 'node:test';
import { chromium } from 'playwright';
import { BrowserTracker, createBrowserLifecycle } from '../../../src/execution/browser-lifecycle.js';
import {
  installDestructiveActionGuard,
  type BlockedRequest,
  type SafetyRequestOptions,
} from '../../../src/safety/guard.js';
import { createOriginPolicy } from '../../../src/safety/origin-policy.js';

async function listen(answer: RequestListener) {
  const server = createServer(answer);
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('a page loads only from the sites the setup names, before and after the rest of the guard is installed', async () => {
  const reached: string[] = [];
  const other = (name: string) =>
    listen((request, response) => {
      reached.push(`${name}${request.url}`);
      response.setHeader('access-control-allow-origin', '*').end('');
    });
  const [styles, statistics] = [await other('styles'), await other('statistics')];
  const app = await listen((request, response) => {
    if (request.url === '/away') return response.writeHead(302, { location: `${statistics.origin}/away` }).end();
    response.setHeader('content-type', 'text/html');
    response.end(`<link rel="stylesheet" href="${styles.origin}/a.css"><script src="${statistics.origin}/s.js"></script>
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><a href="${statistics.origin}/page">Out</a>`);
  });
  const blocked: BlockedRequest[] = [];
  const redirected: BlockedRequest[] = [];
  const safety: SafetyRequestOptions = {
    allowDestructive: true,
    loadPolicy: createOriginPolicy(app.origin, [styles.origin]),
    onBlocked: (request) => blocked.push(request),
    onRedirectedPastRule: (request) => redirected.push(request),
  };
  const browser = await chromium.launch();
  try {
    const lifecycle = createBrowserLifecycle({ browserEngine: 'chromium', browsers: new BrowserTracker(), safety });
    const context = await lifecycle.createContext(browser);
    const page = await lifecycle.createPage(context);
    const script = { method: 'GET', url: `${statistics.origin}/s.js`, reason: 'site', loads: 'script' };

    await page.goto(app.origin);
    assert.deepEqual(blocked.splice(0), [script], 'while Appwalk signs in');
    await installDestructiveActionGuard(context, safety);
    await page.goto(app.origin);
    assert.deepEqual(blocked.splice(0), [script], 'and while it explores, once');
    assert.deepEqual(reached.splice(0), ['styles/a.css', 'styles/a.css']);

    await page.evaluate(
      (url) => {
        const socket = new WebSocket(url);
        return new Promise((closed) => (socket.onclose = closed));
      },
      statistics.origin.replace('http', 'ws'),
    );
    assert.equal(blocked.splice(0)[0]?.loads, 'websocket');

    await page.getByText('Out').click();
    await page.waitForEvent('requestfailed', { timeout: 1000 }).catch(() => undefined);
    assert.deepEqual(
      blocked.map(({ url, loads }) => [url, loads]),
      [[`${statistics.origin}/page`, 'page']],
      'a link that leaves is told apart from what a page loads by itself',
    );
    assert.deepEqual(reached, []);

    await page.goto(`${app.origin}/away`);
    assert.deepEqual(
      redirected.map(({ url }) => url),
      [`${statistics.origin}/away`],
      'a redirect cannot be stopped, so it is reported once',
    );
  } finally {
    await browser.close();
  }
});
