import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { chromium, type BrowserContext, type Response } from 'playwright';
import { EvidenceRecorder, MAX_CAPTURED_BODY_BYTES } from '../../../src/evidence/recorder.js';

test('records browser runtime errors without exposing sensitive values', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const recorder = new EvidenceRecorder(page.context());
    await page.evaluate(() => {
      console.error('token=do-not-print');
      setTimeout(() => {
        throw new Error('password=do-not-print');
      }, 0);
    });
    await page.waitForTimeout(20);

    const drained = recorder.drain();
    assert.equal(drained.runtimeErrors.length, 2);
    assert.equal(drained.runtimeErrors[0]?.kind, 'console_error');
    assert.equal(drained.runtimeErrors[1]?.kind, 'page_error');
    assert.doesNotMatch(JSON.stringify(drained.runtimeErrors), /do-not-print/);
  } finally {
    await browser.close();
  }
});

test('marks request failures caused by a safety block', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const recorder = new EvidenceRecorder(page.context());
    const url = 'https://example.test/api/cart';
    await page.route(url, async (route) => route.abort());
    recorder.markSafetyBlocked({ method: 'POST', url });
    await page.evaluate(async () => {
      try {
        await fetch('https://example.test/api/cart', { method: 'POST' });
      } catch {
        // The rejected fetch is the browser-visible result of the intentional abort.
      }
    });
    await page.waitForTimeout(20);

    const blockedError = recorder.runtimeErrors.find((error) => error.kind === 'request_failed');
    assert.equal(blockedError?.safetyRelated, true);
  } finally {
    await browser.close();
  }
});

test('marks a related fetch console error as safety-related without matching an app-specific message', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const recorder = new EvidenceRecorder(page.context());
    recorder.markSafetyBlocked({ method: 'POST', url: 'https://example.test/api/cart' });
    await page.evaluate(() => console.error('Request failed: Failed to fetch'));

    const consoleError = recorder.runtimeErrors.find((error) => error.kind === 'console_error');
    assert.equal(consoleError?.safetyRelated, true);
  } finally {
    await browser.close();
  }
});

// An app that does not catch its rejected fetch turns the block into an uncaught page error; that error is the
// guard's doing as much as the failed request is, and must not count as a defect of the application.
test('an uncaught page error from a blocked fetch is safety-related, one without any block is not', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const url = 'https://example.test/api/cart';
    await page.route(url, async (route) => route.abort());
    await page.route('https://example.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<p>shop</p>' }),
    );
    await page.goto('https://example.test/');

    const unblocked = new EvidenceRecorder(page.context());
    await page.evaluate(() => {
      void fetch('https://example.test/api/cart', { method: 'POST' });
    });
    await page.waitForTimeout(100);
    assert.notEqual(unblocked.runtimeErrors.find((error) => error.kind === 'page_error')?.safetyRelated, true);
    unblocked.drain();

    const recorder = new EvidenceRecorder(page.context());
    recorder.markSafetyBlocked({ method: 'POST', url });
    await page.evaluate(() => {
      void fetch('https://example.test/api/cart', { method: 'POST' });
    });
    await page.waitForTimeout(100);
    const pageError = recorder.runtimeErrors.find((error) => error.kind === 'page_error');
    assert.match(pageError?.message ?? '', /Failed to fetch/);
    assert.equal(pageError?.safetyRelated, true);
  } finally {
    await browser.close();
  }
});

test('does not block cleanup on a JSON response body that never settles', async () => {
  const context = new EventEmitter() as unknown as BrowserContext;
  const recorder = new EvidenceRecorder(context, undefined, { bodyReadTimeoutMs: 10 });
  const response = {
    request: () => ({ method: () => 'GET', resourceType: () => 'fetch' }),
    url: () => 'https://example.test/api/stream',
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json' }),
    body: () => new Promise<Buffer>(() => undefined),
  } as unknown as Response;

  (context as unknown as { emit: (event: string, value: unknown) => boolean }).emit('response', response);
  await recorder.waitForPendingBodies();

  assert.equal(recorder.network[0]?.body, undefined);
  assert.equal(recorder.network[0]?.bodyReadTimedOut, true);
});

test('does not mutate evidence when a timed-out JSON body resolves later', async () => {
  const context = new EventEmitter() as unknown as BrowserContext;
  const recorder = new EvidenceRecorder(context, undefined, { bodyReadTimeoutMs: 10 });
  let resolveBody!: (body: Buffer) => void;
  const bodyPromise = new Promise<Buffer>((resolve) => {
    resolveBody = resolve;
  });
  const response = {
    request: () => ({ method: () => 'GET', resourceType: () => 'fetch' }),
    url: () => 'https://example.test/api/slow',
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json' }),
    body: () => bodyPromise,
  } as unknown as Response;

  (context as unknown as { emit: (event: string, value: unknown) => boolean }).emit('response', response);
  await recorder.waitForPendingBodies();
  resolveBody(Buffer.from('{"arrivedAfterFinalization":true}'));
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(recorder.network[0]?.body, undefined);
  assert.equal(recorder.network[0]?.bodyReadTimedOut, true);
});

test('captures network and console activity from a second page in the same context with no reattach', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.route('https://app.test/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>ok</h1>' });
    });
    const recorder = new EvidenceRecorder(context);

    const firstPage = await context.newPage();
    await firstPage.goto('https://app.test/');

    // A page opened later in the same context (openTab's mechanism, or a popup the app opens
    // itself) — reattach() is never called for it, unlike before this change.
    const secondPage = await context.newPage();
    await secondPage.goto('https://app.test/second');
    await secondPage.evaluate(() => console.error('second-page-error'));
    await secondPage.waitForTimeout(20);

    const urls = recorder.network.map((entry) => entry.url);
    assert.ok(
      urls.some((url) => url === 'https://app.test/'),
      "first page's navigation was captured",
    );
    assert.ok(
      urls.some((url) => url === 'https://app.test/second'),
      "second page's navigation was captured with no reattach",
    );
    assert.ok(
      recorder.runtimeErrors.some(
        (error) => error.kind === 'console_error' && error.message.includes('second-page-error'),
      ),
      "second page's console error was captured with no reattach",
    );
  } finally {
    await browser.close();
  }
});

test('reattach is idempotent — calling it twice for the same context does not double-count events', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.route('https://app.test/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>ok</h1>' });
    });
    const page = await context.newPage();
    const recorder = new EvidenceRecorder(context);

    // Simulates what happens on every activePage switch (openTab, switchTab) within one context —
    // reattach(page) is called unconditionally; it must not add a second listener each time.
    recorder.reattach(page);
    recorder.reattach(page);
    recorder.reattach(page);

    await page.goto('https://app.test/');
    await page.waitForTimeout(20);

    const matchingEntries = recorder.network.filter((entry) => entry.url === 'https://app.test/');
    assert.equal(matchingEntries.length, 1);
  } finally {
    await browser.close();
  }
});

test('classifies navigation cancellation as lifecycle noise', () => {
  const context = new EventEmitter() as unknown as BrowserContext;
  const recorder = new EvidenceRecorder(context);
  const request = {
    method: () => 'GET',
    url: () => 'https://example.test/catalog',
    failure: () => ({ errorText: 'net::ERR_ABORTED' }),
  };

  (context as unknown as { emit: (event: string, value: unknown) => boolean }).emit('requestfailed', request);

  assert.equal(recorder.runtimeErrors[0]?.kind, 'request_failed');
  assert.equal(recorder.runtimeErrors[0]?.lifecycle, true);
});

// Every response with an error status is also logged by the browser as a console error; counted, a correct 400 to a
// bad upload or a missing image would read as a defect of the page, twice.
test("the browser's own line for an error status stays in the console log and is not a runtime error", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://example.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<p>app</p>' }),
    );
    await page.route('https://example.test/api/upload', (route) => route.fulfill({ status: 415, body: '{}' }));
    await page.goto('https://example.test/');
    const recorder = new EvidenceRecorder(page.context());
    await page.evaluate(async () => {
      await fetch('https://example.test/api/upload', { method: 'POST' });
      console.error('Upload widget crashed');
    });
    await page.waitForTimeout(100);
    const drained = recorder.drain();
    assert.ok(
      drained.console.some((entry) => /status of 415/.test(entry.text)),
      'still in the console log',
    );
    assert.deepEqual(
      drained.runtimeErrors.map((error) => error.message),
      ['Upload widget crashed'],
    );
  } finally {
    await browser.close();
  }
});

// A failure Appwalk staged itself (simulateFailure, setOffline) says nothing about the application; one the server
// produced on its own does. Both are recorded, only the second counts.
test("failures staged by the simulation tools are marked as simulated, the application's own are not", async () => {
  const { createServer } = await import('node:http');
  const { simulateFailure, setOffline } = await import('../../../src/browser/network-simulation.js');
  const server = createServer((req, res) => {
    if (req.url === '/api/flaky') {
      req.socket.destroy();
      return;
    }
    if (req.url === '/api/broken') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<main>shop</main>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as import('node:net').AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${origin}/`);
    const recorder = new EvidenceRecorder(page.context());
    const fetchQuietly = (path: string) =>
      page.evaluate(
        (url) =>
          fetch(url).then(
            () => undefined,
            () => undefined,
          ),
        `${origin}${path}`,
      );

    await simulateFailure(page, '**/api/orders', '503');
    await fetchQuietly('/api/orders');
    await simulateFailure(page, '**/api/cart', 'connectionReset');
    await fetchQuietly('/api/cart');
    await setOffline(page, true);
    await fetchQuietly('/api/stock');
    await setOffline(page, false);
    await page.waitForTimeout(50);
    const staged = recorder.drain();

    // A genuine failure right after a staged one is still the application's.
    await fetchQuietly('/api/flaky');
    await page.waitForTimeout(50);
    const right = recorder.drain();
    assert.ok(
      right.runtimeErrors.some((error) => error.kind === 'request_failed' && error.url?.endsWith('/api/flaky')),
      JSON.stringify(right.runtimeErrors),
    );
    for (const error of right.runtimeErrors) assert.notEqual(error.simulated, true, JSON.stringify(error));

    await page.waitForTimeout(2500);
    await fetchQuietly('/api/broken');
    await page.waitForTimeout(50);
    const genuine = recorder.drain();

    const simulatedNetwork = staged.network.find((entry) => entry.url.endsWith('/api/orders'));
    assert.equal(simulatedNetwork?.status, 503);
    assert.equal(simulatedNetwork?.simulated, true);
    assert.ok(staged.runtimeErrors.length >= 3, JSON.stringify(staged.runtimeErrors));
    for (const error of staged.runtimeErrors) assert.equal(error.simulated, true, JSON.stringify(error));

    const broken = genuine.runtimeErrors.find((error) => error.kind === 'http_error');
    assert.equal(broken?.status, 500);
    assert.notEqual(broken?.simulated, true);
    assert.notEqual(genuine.network.find((entry) => entry.url.endsWith('/api/broken'))?.simulated, true);
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

// The browser logs a line for every request that got no response. The request is recorded itself, with its address,
// so the line is kept in the console log only: counted again it doubles the failure and drops the address it names.
test('a request that got no response is one runtime error, with its address', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://shop.example/**', (route) =>
      route.request().url().endsWith('/beacon')
        ? route.abort('namenotresolved')
        : route.fulfill({ contentType: 'text/html', body: '<main>Shop</main>' }),
    );
    await page.goto('https://shop.example/');
    const recorder = new EvidenceRecorder(page.context());
    await page.evaluate(() => fetch('/beacon').catch(() => undefined));
    await page.waitForTimeout(100);
    const drained = recorder.drain();
    assert.deepEqual(
      drained.runtimeErrors.map((error) => [error.kind, error.url]),
      [['request_failed', 'https://shop.example/beacon']],
    );
    assert.ok(drained.console.some((line) => /^Failed to load resource: net::ERR_/.test(line.text)));
  } finally {
    await browser.close();
  }
});

test('a JSON body is kept up to a size, and a larger one is only said to be there', async () => {
  const context = new EventEmitter();
  const recorder = new EvidenceRecorder(context as unknown as BrowserContext);
  const respondWith = (body: string) =>
    context.emit('response', {
      request: () => ({ method: () => 'GET', resourceType: () => 'fetch' }),
      url: () => 'https://example.test/api/items',
      status: () => 200,
      headers: () => ({ 'content-type': 'application/json' }),
      body: async () => Buffer.from(body),
    } as unknown as Response);
  const quotes = 2;
  respondWith(JSON.stringify('x'.repeat(MAX_CAPTURED_BODY_BYTES - quotes)));
  respondWith(JSON.stringify('x'.repeat(MAX_CAPTURED_BODY_BYTES)));
  respondWith('{"broken":');
  await recorder.waitForPendingBodies();

  const [kept, tooLarge, malformed] = recorder.network;
  assert.equal((kept!.body as string).length, MAX_CAPTURED_BODY_BYTES - quotes);
  assert.equal(kept!.bodyTooLarge, undefined);
  assert.deepEqual([tooLarge!.body, tooLarge!.bodyTooLarge], [undefined, true]);
  assert.deepEqual([malformed!.body, malformed!.bodyTooLarge], [undefined, undefined]);
});
