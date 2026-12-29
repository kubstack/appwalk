import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';
import { createOriginPolicy } from '../../../src/safety/origin-policy.js';
import {
  burst,
  clearCookie,
  check,
  fill,
  pressKey,
  scroll,
  select,
  clearUnusedDialogHandler,
  clearUnusedRouteHandlers,
  handleDialog,
  simulateFailure,
  simulateLatency,
  type BrowserLifecycle,
  download,
} from '../../../src/browser/actions.js';
import type { TabRegistry } from '../../../src/agent/tools.js';
import { BrowserTracker, createBrowserLifecycle } from '../../../src/cli/browser-lifecycle.js';
import type { BlockedRequest } from '../../../src/safety/guard.js';

test('burst enforces its count limit even when called outside tool dispatch', async () => {
  const page = {} as import('playwright').Page;
  for (const count of [0, 2.5, 21]) {
    await assert.rejects(
      burst(page, 'click', '#target', count),
      /burst: count must be a safe integer between 1 and 20\./,
    );
  }
});

test('dialog handlers are discarded when the following action does not consume them', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<main id="ready">Ready</main>');

    await executeToolCall(page, { id: '1', name: 'handleDialog', input: { behavior: 'accept' } });
    const result = await executeToolCall(page, { id: '2', name: 'waitFor', input: { locator: '#ready' } });

    assert.match(
      result.snapshot,
      /dialog handler was armed but no dialog appeared during this action; it was discarded/,
    );
    assert.equal(clearUnusedDialogHandler(page), false);
  } finally {
    await browser.close();
  }
});

test('network simulation handlers unroute even when settling the route fails', async () => {
  type RouteHandler = (route: import('playwright').Route) => Promise<void>;
  let failureHandler: RouteHandler | undefined;
  let latencyHandler: RouteHandler | undefined;
  let failureUnroutes = 0;
  let latencyUnroutes = 0;
  const failurePage = {
    context: () => ({}),
    route: async (_pattern: string, handler: RouteHandler) => {
      failureHandler = handler;
    },
    unroute: async () => {
      failureUnroutes++;
    },
  } as unknown as import('playwright').Page;
  const latencyPage = {
    route: async (_pattern: string, handler: RouteHandler) => {
      latencyHandler = handler;
    },
    unroute: async () => {
      latencyUnroutes++;
    },
  } as unknown as import('playwright').Page;

  await simulateFailure(failurePage, '**/api/failure', '500');
  await assert.rejects(
    failureHandler!({
      request: () => ({ url: () => 'http://localhost/api/failure' }),
      fulfill: async () => {
        throw new Error('fulfill failed');
      },
    } as unknown as import('playwright').Route),
    /fulfill failed/,
  );
  await simulateLatency(latencyPage, '**/api/slow', 0);
  await assert.rejects(
    latencyHandler!({
      request: () => ({ url: () => 'http://localhost/api/slow' }),
      fallback: async () => {
        throw new Error('fallback failed');
      },
    } as unknown as import('playwright').Route),
    /fallback failed/,
  );

  assert.equal(failureUnroutes, 1);
  assert.equal(latencyUnroutes, 1);

  await simulateFailure(failurePage, '**/api/never-requested', '404');
  await simulateLatency(latencyPage, '**/api/never-requested', 0);
  assert.equal(await clearUnusedRouteHandlers(failurePage), 1);
  assert.equal(await clearUnusedRouteHandlers(latencyPage), 1);
  assert.equal(failureUnroutes, 2);
  assert.equal(latencyUnroutes, 2);
});

test('clearUnusedDialogHandler removes the exact armed listener', () => {
  let armedListener: unknown;
  let removedListener: unknown;
  const page = {
    once: (_event: string, listener: unknown) => {
      armedListener = listener;
    },
    off: (_event: string, listener: unknown) => {
      removedListener = listener;
    },
  } as unknown as import('playwright').Page;

  handleDialog(page, 'dismiss');

  assert.equal(clearUnusedDialogHandler(page), true);
  assert.equal(removedListener, armedListener);
  assert.equal(clearUnusedDialogHandler(page), false);
});

test('navigate rejects non-web URLs before calling Playwright', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'navigate', input: { url: 'file:///tmp/secret.txt' } }),
      /navigate URL must be a valid absolute http or https URL\./,
    );
  } finally {
    await browser.close();
  }
});

test('navigating to an address that serves a file says so and points to the download action', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/**', async (route) => {
      if (route.request().url().endsWith('.csv')) {
        await route.fulfill({ headers: { 'content-disposition': 'attachment; filename=prices.csv' }, body: 'a,b' });
      } else {
        await route.fulfill({ contentType: 'text/html', body: '<h1>Files</h1>' });
      }
    });
    await page.goto('https://app.test/files');
    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'navigate', input: { url: 'https://app.test/prices.csv' } }),
      (error: Error) => {
        assert.match(error.message, /^navigate: https:\/\/app\.test\/prices\.csv starts a file download/);
        assert.match(error.message, /use the download action on the link or button that starts it/);
        return true;
      },
    );
    assert.equal(page.url(), 'https://app.test/files');
  } finally {
    await browser.close();
  }
});

test('executes expanded pointer, drag, download, and state assertion actions', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/file.txt', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'content-disposition': 'attachment; filename=export.txt' },
        body: 'export',
      });
    });
    await page.setContent(`
      <button id="target">Target</button>
      <div id="source" draggable="true">Source</div>
      <div id="drop">Drop</div>
      <input id="value" value="ready">
      <input id="checked" type="checkbox" checked>
      <button id="disabled" disabled>Disabled</button>
      <select id="tags" multiple><option value="one">One</option><option value="two">Two</option><option value="three">Three</option></select>
      <div class="item">One</div><div class="item">Two</div>
      <a id="download" href="https://app.test/file.txt" download>Download</a>
      <script>
        target.addEventListener('dblclick', () => target.dataset.doubleClicked = 'true');
        source.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', 'source'));
        drop.addEventListener('dragover', event => event.preventDefault());
        drop.addEventListener('drop', () => drop.dataset.dropped = 'true');
      </script>
    `);

    await executeToolCall(page, { id: '1', name: 'doubleClick', input: { locator: '#target' } });
    assert.equal(await page.locator('#target').getAttribute('data-double-clicked'), 'true');

    await executeToolCall(page, { id: '2', name: 'dragAndDrop', input: { source: '#source', target: '#drop' } });
    assert.equal(await page.locator('#drop').getAttribute('data-dropped'), 'true');

    const downloadResult = await executeToolCall(page, { id: '3', name: 'download', input: { locator: '#download' } });
    assert.match(downloadResult.snapshot, /Download - export\.txt \(6 bytes\)/);
    assert.deepEqual(
      downloadResult.download,
      { bytes: 6 },
      'the finished download is recorded as data, not only as text',
    );

    await executeToolCall(page, { id: '3b', name: 'select', input: { locator: '#tags', value: ['one', 'three'] } });
    assert.deepEqual(
      await page
        .locator('#tags')
        .evaluate((element) =>
          Array.from((element as HTMLSelectElement).selectedOptions).map((option) => option.value),
        ),
      ['one', 'three'],
    );

    for (const [id, input] of [
      ['4', { expectationIndex: 1, assertion: 'value', locator: '#value', value: 'ready' }],
      ['5', { expectationIndex: 2, assertion: 'checked', locator: '#checked' }],
      ['6', { expectationIndex: 3, assertion: 'disabled', locator: '#disabled' }],
      ['7', { expectationIndex: 4, assertion: 'count', locator: '.item', expectedCount: 2 }],
    ] as const) {
      const result = await executeToolCall(page, { id, name: 'verifyExpectation', input });
      assert.equal(result.expectation?.status, 'met');
    }
  } finally {
    await browser.close();
  }
});

test("apiRequest reaches the API directly, using the current session's cookies", async () => {
  // page.request is a real, separate HTTP client — page.route() mocks (which don't touch real
  // DNS/network) can't stand in for the target here the way they do for browser-driven requests;
  // a real local server is needed, same reasoning as the WebSocket and setOffline tests above.
  const { createServer } = await import('node:http');
  let seenCookie: string | undefined;
  const server = createServer((req, res) => {
    if (req.url === '/login') {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'session=abc123; Path=/' });
      res.end('<h1>ok</h1>');
      return;
    }
    if (req.url === '/api/admin') {
      seenCookie = req.headers.cookie;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ secret: true }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/login`);

    const apiUrl = `http://127.0.0.1:${port}/api/admin`;
    const result = await executeToolCall(page, { id: '1', name: 'apiRequest', input: { method: 'GET', url: apiUrl } });

    assert.equal(seenCookie, 'session=abc123', 'the request must carry the same session cookies as the browser');
    assert.match(result.snapshot, new RegExp(`API GET ${apiUrl.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')} -> 200`));
    assert.match(result.snapshot, /"secret":true/);
  } finally {
    await browser.close();
    server.close();
  }
});

test('apiRequest rejects a non-GET/HEAD method at runtime, not just via the tool schema', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');

    // A nonexistent domain: if the runtime guard didn't run before dispatch, this would instead
    // reject with a DNS/network error, not the guard's own message — proving the check happens
    // before any request is attempted, not just that *some* rejection occurred.
    await assert.rejects(
      executeToolCall(page, {
        id: '1',
        name: 'apiRequest',
        input: { method: 'DELETE', url: 'https://this-domain-does-not-exist.invalid/api/thing' },
      }),
      /Invalid input for tool "apiRequest": \$\.method must be one of GET, HEAD\./,
    );
  } finally {
    await browser.close();
  }
});

test('apiRequest applies URL safety rules while keeping GET allowed elsewhere', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/api/read-only`;
  const blocked: BlockedRequest[] = [];
  const safety = {
    allowDestructive: false,
    config: { block: [url], allow: [] },
    onBlocked: (request: BlockedRequest) => blocked.push(request),
  };

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'apiRequest', input: { method: 'GET', url } }, undefined, { safety }),
      /apiRequest: blocked by safety policy: GET/,
    );
    assert.deepEqual(blocked, [{ method: 'GET', url: `http://127.0.0.1:${port}/api/read-only`, reason: 'url' }]);

    const allowedUrl = `${url}/allowed`;
    const allowed = await executeToolCall(
      page,
      { id: '2', name: 'apiRequest', input: { method: 'GET', url: allowedUrl } },
      undefined,
      {
        safety: { allowDestructive: false, config: { block: [`http://127.0.0.1:${port}/**`], allow: [allowedUrl] } },
      },
    );
    assert.match(allowed.snapshot, /API GET .*\/allowed -> 200/);
  } finally {
    await browser.close();
    server.close();
  }
});

test('documents why apiRequest is read-only-only: page.request bypasses the context-level safety guard entirely', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    let routeSawIt = false;
    await context.route('**/*', async (route) => {
      routeSawIt = true;
      await route.abort();
    });
    const page = await context.newPage();

    // If this ever starts failing because Playwright made page.request respect context.route(),
    // that's good news — it would mean apiRequest could safely support mutating methods too by
    // routing them through the same guard, instead of being restricted to GET/HEAD.
    const response = await page.request.get(`http://127.0.0.1:${port}/`).catch((error: Error) => error);
    assert.equal(routeSawIt, false, 'context.route() must not see an APIRequestContext call');
    assert.ok(!(response instanceof Error), 'the request must succeed unblocked, proving the guard never saw it');
  } finally {
    await browser.close();
    server.close();
  }
});

test('a 0-byte download is a failed action, so it cannot count as the exporter completing a download', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/empty.txt', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'content-disposition': 'attachment; filename=empty.txt' },
        body: '',
      });
    });
    await page.setContent(`<a id="download" href="https://app.test/empty.txt" download>Download</a>`);

    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'download', input: { locator: '#download' } }),
      /Download - empty\.txt is empty \(0 bytes\)/,
    );
  } finally {
    await browser.close();
  }
});

test("a download that fails is a failed action with Playwright's reason, not a success", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/**', async (route) => {
      if (route.request().url().endsWith('/page')) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: `<a id="download" href="/broken.bin" download>Download</a>`,
        });
        return;
      }
      // A Content-Length promising far more than the body actually delivers reliably makes
      // Playwright report the download as failed/canceled — a real, reproducible failure, not a
      // contrived one.
      await route.fulfill({
        status: 200,
        headers: { 'content-disposition': 'attachment; filename=broken.bin', 'content-length': '1000000' },
        body: 'short',
      });
    });
    await page.goto('https://app.test/page');

    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'download', input: { locator: '#download' } }),
      /Download - broken\.bin FAILED: /,
    );
  } finally {
    await browser.close();
  }
});

test('setOffline drops every request in the context, not just one armed request, and restores it again', async () => {
  // A page.route() mock never actually reaches Chromium's network layer, so setOffline (which
  // simulates that layer being down) wouldn't affect it — a real local server is needed to
  // genuinely exercise the same network path a real request takes, without depending on the
  // outside internet being reachable from wherever this test runs.
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);

    const beforeOk = await page.evaluate(
      (p) =>
        fetch(`http://127.0.0.1:${p}/api`)
          .then(() => true)
          .catch(() => false),
      port,
    );
    assert.equal(beforeOk, true, 'sanity check: the real local server is reachable before going offline');

    await executeToolCall(page, { id: '1', name: 'setOffline', input: { offline: true } });
    const firstFailed = await page.evaluate(
      (p) =>
        fetch(`http://127.0.0.1:${p}/api/one`)
          .then(() => false)
          .catch(() => true),
      port,
    );
    const secondFailed = await page.evaluate(
      (p) =>
        fetch(`http://127.0.0.1:${p}/api/two`)
          .then(() => false)
          .catch(() => true),
      port,
    );
    assert.equal(firstFailed, true, 'first request must fail while offline');
    assert.equal(secondFailed, true, 'a second, different request must also fail — not just the first one armed');

    await executeToolCall(page, { id: '2', name: 'setOffline', input: { offline: false } });
    const restored = await page.evaluate(
      (p) =>
        fetch(`http://127.0.0.1:${p}/api/one`)
          .then(() => true)
          .catch(() => false),
      port,
    );
    assert.equal(restored, true, 'connectivity must be restored after setOffline(false)');
  } finally {
    await browser.close();
    server.close();
  }
});

test('verifyExpectation catches a value that becomes true shortly after the check starts, not just an already-true one', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="status" hidden>Saved</div>
      <input id="field" value="">
      <script>
        setTimeout(() => {
          document.getElementById('status').hidden = false;
          document.getElementById('field').value = 'saved-value';
        }, 300);
      </script>
    `);

    // Fired immediately, the same instant the delayed update is only just armed — this is exactly
    // the race a real async re-render creates, and would have read as "violated" before polling.
    const visibleResult = await executeToolCall(page, {
      id: '1',
      name: 'verifyExpectation',
      input: { expectationIndex: 1, assertion: 'visible', locator: '#status' },
    });
    assert.equal(visibleResult.expectation?.status, 'met');

    const valueResult = await executeToolCall(page, {
      id: '2',
      name: 'verifyExpectation',
      input: { expectationIndex: 2, assertion: 'value', locator: '#field', value: 'saved-value' },
    });
    assert.equal(valueResult.expectation?.status, 'met');
  } finally {
    await browser.close();
  }
});

test('verifyExpectation still reports violated for a condition that never becomes true', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="status" hidden>Saved</div>`);

    const result = await executeToolCall(page, {
      id: '1',
      name: 'verifyExpectation',
      input: { expectationIndex: 1, assertion: 'visible', locator: '#status' },
    });
    assert.equal(result.expectation?.status, 'violated');
  } finally {
    await browser.close();
  }
});

test('openTab and switchTab track multiple pages by id and share live storage like real browser tabs', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    // openTab requires an explicit context — the browser.newPage() shorthand reserves its context for
    // a single page and rejects a second context.newPage(), which is exactly what openTab needs to
    // produce a genuine second tab instead of a storageState clone.
    const context = await browser.newContext();
    await context.route('https://app.test/cart', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Cart</h1>' });
    });
    const originalPage = await context.newPage();
    await originalPage.goto('https://app.test/cart');
    await originalPage.evaluate(() => localStorage.setItem('counter', '1'));
    const tabs: TabRegistry = new Map([['tab-0', originalPage]]);
    const browserLifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium' });

    const openResult = await executeToolCall(originalPage, { id: '1', name: 'openTab', input: {} }, tabs, {
      browserLifecycle,
    });
    assert.match(openResult.snapshot, /Opened tab: tab-1\. Open tabs: tab-0, tab-1 \(active: tab-1\)\./);
    assert.ok(openResult.activePage);
    assert.equal(tabs.size, 2);
    const newTabPage = openResult.activePage!;
    assert.equal(tabs.get('tab-1'), newTabPage);
    assert.equal(tabs.get('tab-0'), originalPage);

    // Real shared storage, not a point-in-time clone: the new tab sees what the original tab has right
    // now, and a write made in the new tab is visible back in the original tab too — both directions,
    // proving it's the same underlying store rather than two copies that happened to start equal.
    assert.equal(await newTabPage.evaluate(() => localStorage.getItem('counter')), '1');
    await newTabPage.evaluate(() => localStorage.setItem('counter', '2'));
    assert.equal(await originalPage.evaluate(() => localStorage.getItem('counter')), '2');

    const switchResult = await executeToolCall(
      newTabPage,
      { id: '2', name: 'switchTab', input: { tabId: 'tab-0' } },
      tabs,
    );
    assert.match(switchResult.snapshot, /Switched to tab: tab-0\. Open tabs: tab-0, tab-1 \(active: tab-0\)\./);
    assert.equal(switchResult.activePage, originalPage);

    await assert.rejects(
      executeToolCall(newTabPage, { id: '3', name: 'switchTab', input: { tabId: 'tab-9' } }, tabs),
      /no open tab with id "tab-9"/,
    );

    await assert.rejects(
      executeToolCall(originalPage, { id: '4', name: 'openTab', input: {} }),
      /no tab registry available/,
    );
  } finally {
    await browser.close();
  }
});

test('openInNewTab uses the shared lifecycle before navigating the replacement context', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.route('https://app.test/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Original</h1>' });
    });
    const page = await context.newPage();
    await page.goto('https://app.test/start');
    await page.evaluate(() => localStorage.setItem('session-marker', 'kept'));

    let preparedContexts = 0;
    let preparedPages = 0;
    const lifecycle: BrowserLifecycle = {
      launchBrowser: async () => chromium.launch({ headless: true }),
      createContext: async (targetBrowser, storageState) => targetBrowser.newContext({ storageState }),
      createPage: async (targetContext) => targetContext.newPage(),
      prepareContext: async (targetContext) => {
        preparedContexts += 1;
        await targetContext.route('https://app.test/**', async (route) => {
          await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Prepared</h1>' });
        });
      },
      preparePage: async () => {
        preparedPages += 1;
      },
    };

    const result = await executeToolCall(page, { id: '1', name: 'openInNewTab', input: {} }, undefined, {
      browserLifecycle: lifecycle,
    });

    assert.equal(preparedContexts, 1);
    assert.equal(preparedPages, 1);
    assert.equal(await result.activePage?.evaluate(() => localStorage.getItem('session-marker')), 'kept');
    assert.match(result.activePage ? ((await result.activePage.textContent('h1')) ?? '') : '', /Prepared/);
  } finally {
    await browser.close();
  }
});

test('reopenBrowser launches the configured browser and prepares its context before navigation', async () => {
  const browser = await chromium.launch({ headless: true });
  let reopenedBrowser: import('playwright').Browser | undefined;
  try {
    const context = await browser.newContext();
    await context.route('https://app.test/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Original</h1>' });
    });
    const page = await context.newPage();
    await page.goto('https://app.test/start');
    await page.evaluate(() => localStorage.setItem('session-marker', 'kept'));

    let preparedContexts = 0;
    let preparedPages = 0;
    const lifecycle: BrowserLifecycle = {
      launchBrowser: async () => chromium.launch({ headless: true }),
      createContext: async (targetBrowser, storageState) => targetBrowser.newContext({ storageState }),
      createPage: async (targetContext) => targetContext.newPage(),
      prepareContext: async (targetContext) => {
        preparedContexts += 1;
        await targetContext.route('https://app.test/**', async (route) => {
          await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Reopened</h1>' });
        });
      },
      preparePage: async () => {
        preparedPages += 1;
      },
    };

    const result = await executeToolCall(page, { id: '1', name: 'reopenBrowser', input: {} }, undefined, {
      browserLifecycle: lifecycle,
    });
    reopenedBrowser = result.activePage?.context().browser() ?? undefined;

    assert.equal(preparedContexts, 1);
    assert.equal(preparedPages, 1);
    assert.equal(await result.activePage?.evaluate(() => localStorage.getItem('session-marker')), 'kept');
    assert.match(result.activePage ? ((await result.activePage.textContent('h1')) ?? '') : '', /Reopened/);
  } finally {
    await reopenedBrowser?.close();
    await browser.close();
  }
});

// `download` starts waiting for the event before it clicks. If the click then fails, nothing awaits that wait,
// and when it times out Node treats it as an unhandled rejection and ends the whole process.
test('a download whose click fails rejects to its caller and leaves no unhandled rejection behind', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(300);
    await page.setContent('<button id="export">Export</button>');

    await assert.rejects(download(page, '#no-such-control', { startTimeoutMs: 300 }), /Timeout 300ms exceeded/);
    await new Promise((resolve) => setTimeout(resolve, 900));

    assert.deepEqual(unhandled, [], 'the abandoned wait for a download event must not surface later');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await browser.close();
  }
});

test('a click that starts no download rejects once the download start timeout passes, with nothing left over', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<button id="export">Export</button>');

    await assert.rejects(
      download(page, '#export', { startTimeoutMs: 300 }),
      /Timeout 300ms exceeded while waiting for event "download"/,
    );
    await new Promise((resolve) => setTimeout(resolve, 600));

    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await browser.close();
  }
});

function startStreamingServer(): Promise<{
  origin: string;
  state: { sent: number; closed: boolean };
  stop: () => void;
}> {
  const state = { sent: 0, closed: false };
  const server = createServer((request, response) => {
    if (request.url === '/endless.bin') {
      response.writeHead(200, {
        'content-disposition': 'attachment; filename=endless.bin',
        'content-type': 'application/octet-stream',
      });
      const timer = setInterval(() => {
        state.sent += 1024;
        response.write(Buffer.alloc(1024, 1));
      }, 25);
      response.on('close', () => {
        state.closed = true;
        clearInterval(timer);
      });
      return;
    }
    if (request.url === '/slow.bin') {
      // Finishes, but not instantly: three chunks over ~450 ms.
      response.writeHead(200, {
        'content-disposition': 'attachment; filename=slow.bin',
        'content-type': 'application/octet-stream',
      });
      let chunks = 0;
      const timer = setInterval(() => {
        response.write(Buffer.alloc(1024, 2));
        if (++chunks === 3) {
          clearInterval(timer);
          response.end();
        }
      }, 150);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      '<a id="endless" href="/endless.bin" download>All data</a><a id="slow" href="/slow.bin" download>Slow</a>',
    );
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        origin: `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`,
        state,
        stop: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    ),
  );
}

// A download that never finishes used to make `download` wait forever: nothing bounded the wait for the file to
// be complete, only the wait for it to start.
test(
  'a download that never finishes is cancelled and reported as failed, not waited on forever',
  { timeout: 20_000 },
  async () => {
    const app = await startStreamingServer();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(app.origin);

      const startedAt = Date.now();
      await assert.rejects(
        download(page, '#endless', { completeTimeoutMs: 400 }),
        /Download - endless\.bin FAILED: did not finish within 400ms and was cancelled/,
      );

      assert.ok(Date.now() - startedAt < 8000, 'returned promptly instead of waiting for the end of the stream');
      // Cancelled for real: the browser dropped the connection, so the server stops being asked to send more.
      const deadline = Date.now() + 5000;
      while (!app.state.closed && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(app.state.closed, true, 'the browser stopped receiving the stream');
    } finally {
      await browser.close();
      app.stop();
    }
  },
);

test('a download that finishes within the limit is still reported as a success', { timeout: 20_000 }, async () => {
  const app = await startStreamingServer();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(app.origin);

    const result = await download(page, '#slow', { completeTimeoutMs: 5000 });

    assert.match(result.snapshot, /Download - slow\.bin \(3072 bytes\)/);
    assert.doesNotMatch(result.snapshot, /FAILED/);
  } finally {
    await browser.close();
    app.stop();
  }
});

test('a burst in which not even the first repetition could be performed fails instead of reporting success', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<button id="real">Buy</button>');

    await assert.rejects(burst(page, 'click', '#no-such-button', 3), /burst: no repetition could be performed/);
  } finally {
    await browser.close();
  }
});

test('a burst that stopped after some repetitions still reports what it did', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    // The button removes itself on the first click, like a submit that navigates away.
    await page.setContent('<button id="go" onclick="this.remove()">Go</button>');

    const result = await burst(page, 'click', '#go', 3);

    assert.match(result.snapshot, /Burst: completed 1\/3 repetitions, then stopped/);
  } finally {
    await browser.close();
  }
});

// The network a burst caused is read right after it returns, so every response must already have arrived by then.
// A server slower than the old fixed half-second settle used to have its answers land in the next step.
async function slowEndpointServer(delayMs: number) {
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      res.end(`<button id="buy" onclick="fetch('/api/order', { method: 'POST' })">Buy</button>`);
      return;
    }
    setTimeout(() => {
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    }, delayMs);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as import('node:net').AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, stop: () => server.close() };
}

test('a burst waits for the responses of a slow endpoint before it returns', async () => {
  const app = await slowEndpointServer(900);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const responses: string[] = [];
    page.context().on('response', (response) => {
      if (response.url().endsWith('/api/order')) responses.push(response.url());
    });
    await page.goto(app.url);

    const result = await burst(page, 'click', '#buy', 3);

    assert.equal(responses.length, 3, 'every answer to the burst must have arrived when burst returns');
    assert.doesNotMatch(result.snapshot, /not answered/);
  } finally {
    await browser.close();
    app.stop();
  }
});

test('a burst reports the requests that still had no answer when its wait ran out', async () => {
  const app = await slowEndpointServer(60_000);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(app.url);

    const result = await burst(page, 'click', '#buy', 2);

    assert.match(result.snapshot, /2 requests? sent by the burst had not been answered/);
  } finally {
    await browser.close();
    app.stop();
  }
});

test('navigate and apiRequest refuse an origin outside the policy, before any request is made', async () => {
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const other = createServer((request, response) => {
    requested.push(`other${request.url ?? ''}`);
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('other');
  });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  const otherPort = (other.address() as { port: number }).port;
  const target = `http://127.0.0.1:${port}/`;
  const elsewhere = `http://127.0.0.1:${otherPort}/secret`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const safety = { allowDestructive: false, originPolicy: createOriginPolicy(target) };

    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'navigate', input: { url: elsewhere } }, undefined, { safety }),
      /navigate: http:\/\/127\.0\.0\.1:\d+ is outside the allowed origins/,
    );
    await assert.rejects(
      executeToolCall(page, { id: '2', name: 'apiRequest', input: { method: 'GET', url: elsewhere } }, undefined, {
        safety,
      }),
      /apiRequest: .* is outside the allowed origins/,
    );
    assert.deepEqual(requested, [], 'the refused request never reached any server');

    const own = await executeToolCall(page, { id: '3', name: 'navigate', input: { url: target } }, undefined, {
      safety,
    });
    assert.match(own.url, new RegExp(`^${target}`));

    const allowed = {
      allowDestructive: false,
      originPolicy: createOriginPolicy(target, [`http://127.0.0.1:${otherPort}`]),
    };
    const reached = await executeToolCall(
      page,
      { id: '4', name: 'apiRequest', input: { method: 'GET', url: elsewhere } },
      undefined,
      { safety: allowed },
    );
    assert.match(reached.snapshot, /-> 200/);
    assert.deepEqual(requested, ['/', 'other/secret'], 'the application, then the allowed origin');
  } finally {
    await browser.close();
    server.close();
    other.close();
  }
});

// Why a burst stopped is told as what it was, so the agent and the report do not blame a navigation for a button
// that was disabled or covered.
for (const [name, html, expected] of [
  ['removed', '<button id="go" onclick="this.remove()">Go</button>', /the target is gone from the page/],
  ['disabled', '<button id="go" onclick="this.disabled = true">Go</button>', /the target became disabled/],
  [
    'covered',
    '<button id="go" onclick="document.body.insertAdjacentHTML(\'beforeend\', \'<div style=&quot;position:fixed;inset:0&quot;></div>\')">Go</button>',
    /another element covered the target/,
  ],
] as const) {
  test(`a burst that stopped because the target was ${name} says so`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(html);
      const result = await burst(page, 'click', '#go', 3);
      assert.match(result.snapshot, /Burst: completed 1\/3 repetitions, then stopped/);
      assert.match(result.snapshot, expected);
    } finally {
      await browser.close();
    }
  });
}

// A page often answers an action a moment later (a request, a debounce). The step result is what the agent decides
// from, so every action that can cause such an answer waits for it the same way a click does.
const LATE_ANSWER_PAGE = `
  <input id="field" aria-label="Field">
  <select id="choice" aria-label="Choice"><option>a</option><option>b</option></select>
  <input id="flag" type="checkbox" aria-label="Flag">
  <output id="answer"></output>
  <script>
    const answer = (text) => setTimeout(() => { document.getElementById('answer').textContent = text; }, 200);
    document.getElementById('field').addEventListener('keydown', (event) => { if (event.key === 'Enter') answer('after-enter'); });
    document.getElementById('field').addEventListener('input', () => answer('after-fill'));
    document.getElementById('choice').addEventListener('change', () => answer('after-select'));
    document.getElementById('flag').addEventListener('change', () => answer('after-check'));
  </script>`;

for (const [name, run, expected] of [
  ['pressKey', (page: import('playwright').Page) => pressKey(page, '#field', 'Enter'), 'after-enter'],
  ['fill', (page: import('playwright').Page) => fill(page, '#field', 'x'), 'after-fill'],
  ['select', (page: import('playwright').Page) => select(page, '#choice', 'b'), 'after-select'],
  ['check', (page: import('playwright').Page) => check(page, '#flag'), 'after-check'],
] as const) {
  test(`${name} returns the page as it is after the page has answered`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(LATE_ANSWER_PAGE);
      const result = await run(page);
      assert.match(result.snapshot, new RegExp(expected));
    } finally {
      await browser.close();
    }
  });
}

test('scroll without a locator moves the scroller that holds the content, not only the document', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    // The document does not scroll; an inner container does, as in most single-page application shells.
    await page.setContent(`
      <style>html, body { height: 100%; margin: 0; overflow: hidden } #shell { height: 100%; overflow-y: auto }</style>
      <div id="shell"><div style="height: 5000px">tall content</div></div>`);
    await scroll(page);
    assert.ok((await page.evaluate(() => document.getElementById('shell')!.scrollTop)) > 0);

    await page.setContent('<div style="height: 5000px">tall document</div>');
    await scroll(page);
    assert.ok((await page.evaluate(() => document.scrollingElement!.scrollTop)) > 0);
  } finally {
    await browser.close();
  }
});

test('a storage summary does not hang on an IndexedDB database that is waiting on another connection', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main>app</main>' }),
    );
    await page.goto('https://app.test/');
    // One connection stays open on version 1 and ignores the request to close; a second asks for version 2 and is
    // blocked behind it. Opening the database for a look then waits in the same queue, behind that request.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const first = indexedDB.open('shop', 1);
          first.onupgradeneeded = () => first.result.createObjectStore('orders');
          first.onsuccess = () => {
            const second = indexedDB.open('shop', 2);
            second.onblocked = () => resolve();
          };
        }),
    );
    const started = Date.now();
    const result = await Promise.race([
      clearCookie(page),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('still waiting after 20 s')), 20_000)),
    ]);
    assert.match(result.snapshot, /indexedDB: shop \(unavailable/);
    assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
  } finally {
    await browser.close();
  }
});

// A control that only a mouse can use looks the same in the page as one a keyboard can; pressing a key on it is how
// the difference shows, so the result has to say it.
test('clearStorage removes one key or all of them from both storages, and says what is left', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/', (route) => route.fulfill({ contentType: 'text/html', body: '<p>App</p>' }));
    await page.goto('https://app.test/');
    await page.evaluate(() => {
      localStorage.setItem('login', 'a');
      localStorage.setItem('draft', 'b');
      sessionStorage.setItem('login', 'c');
    });
    const one = await executeToolCall(page, { id: '1', name: 'clearStorage', input: { name: 'login' } });
    assert.match(one.snapshot, /localStorage keys: draft; sessionStorage keys: \(none\)/);
    const all = await executeToolCall(page, { id: '2', name: 'clearStorage', input: {} });
    assert.match(all.snapshot, /localStorage keys: \(none\); sessionStorage keys: \(none\)/);
  } finally {
    await browser.close();
  }
});

test('a downloaded text file is shown with its content', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<a id="export" download="tasks.csv" href="data:text/csv,task,done%0AWater,no">Export</a>');
    const result = await executeToolCall(page, { id: '1', name: 'download', input: { locator: '#export' } });
    assert.match(
      result.snapshot,
      /Download - tasks\.csv \(18 bytes\)\. The file is text \(UTF-8, 2 lines\):\n> task,done\n> Water,no$/,
    );
  } finally {
    await browser.close();
  }
});

test('pressKey says where the keyboard focus is after the key', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <label>Title <input id="title" value="secret draft"></label>
      <textarea id="trap" aria-label="Note" onkeydown="if (event.key === 'Tab') event.preventDefault()"></textarea>
      <button id="remove" onclick="this.remove()">Remove</button>
      <input id="unnamed" value="secret draft">
    `);
    const focusAfter = async (locator: string, key: string) => {
      const result = await executeToolCall(page, { id: '1', name: 'pressKey', input: { locator, key } });
      return /^Keyboard: (.*)$/m.exec(result.snapshot)?.[1];
    };
    assert.equal(await focusAfter('body', 'Tab'), 'the focus is now on input "Title".', 'the first key on a page');
    assert.equal(await focusAfter('#title', 'Tab'), 'the focus is now on textarea "Note".');
    assert.equal(await focusAfter('#trap', 'Tab'), 'the focus stayed on textarea "Note".');
    assert.equal(await focusAfter('#title', 'a'), 'the focus stayed on input "Title".', 'the value is not repeated');
    assert.equal(await focusAfter('#unnamed', 'a'), 'the focus stayed on input without a name.');
    assert.match((await focusAfter('#remove', 'Enter')) ?? '', /^the focus is on no element/);
  } finally {
    await browser.close();
  }
});

test('pressKey says when its element cannot take keyboard focus, and stays quiet when it can', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button id="real">Save</button>
      <div id="fake" onclick="this.textContent='clicked'">Contact support</div>
      <a id="nohref" onclick="this.textContent='opened'">Cart</a>
      <div id="custom" role="button" tabindex="0">Menu</div>
      <details><summary>More</summary><a id="folded" href="#more">Details</a></details>
    `);
    const folded = await executeToolCall(page, {
      id: '1',
      name: 'pressKey',
      input: { locator: '#folded', key: 'Enter' },
    });
    assert.match(folded.snapshot, /Keyboard: #folded is hidden/);
    assert.doesNotMatch(folded.snapshot, /cannot operate it/);
    for (const locator of ['#real', '#custom']) {
      const result = await executeToolCall(page, { id: '1', name: 'pressKey', input: { locator, key: 'Enter' } });
      assert.doesNotMatch(result.snapshot, /cannot take keyboard focus/, locator);
    }
    for (const locator of ['#fake', '#nohref']) {
      const result = await executeToolCall(page, { id: '1', name: 'pressKey', input: { locator, key: 'Enter' } });
      assert.match(
        result.snapshot,
        new RegExp(`Keyboard: ${locator} cannot take keyboard focus, so Enter did not reach it`),
      );
    }
  } finally {
    await browser.close();
  }
});
