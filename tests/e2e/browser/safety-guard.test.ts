import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright';
import { simulateFailure, simulateLatency } from '../../../src/browser/network-simulation.js';
import { installResponseFixtures } from '../../../src/response/install-fixtures.js';
import { evaluateSafetyRequest, installDestructiveActionGuard } from '../../../src/safety/guard.js';

// Playwright dispatches the most-recently-registered route handler first for an overlapping
// pattern, and a handler that calls route.continue()/fulfill()/abort() does not chain to an
// earlier one — so the content mock (an exact page URL) is registered *after* the guard, letting
// it win for page loads, while the broad guard is the only handler left for anything else (the
// /api/cart fetches below), which is exactly what each test needs to exercise.
async function pageServedFrom(context: import('playwright').BrowserContext) {
  await context.route('https://app.test/', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>ok</h1>' });
  });
  const page = await context.newPage();
  await page.goto('https://app.test/');
  return page;
}

test('a context-level guard blocks a destructive request from a second page in the same context, with no reinstall', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const blocked: Array<{ method: string; url: string }> = [];

    // Installed once, on the context — never called again for the second page below.
    await installDestructiveActionGuard(context, {
      allowDestructive: false,
      onBlocked: (request) => blocked.push(request),
    });

    const firstPage = await pageServedFrom(context);
    await firstPage.evaluate(async () => {
      try {
        await fetch('https://app.test/api/cart', { method: 'POST' });
      } catch {
        /* aborted */
      }
    });

    // A page appwalk itself opens later in the same context (openTab's mechanism) — no call to
    // installDestructiveActionGuard happens for it here, unlike the page-scoped guard this
    // replaces, which needed exactly that to protect a second tab.
    const secondPage = await context.newPage();
    await secondPage.goto('https://app.test/');
    await secondPage.evaluate(async () => {
      try {
        await fetch('https://app.test/api/cart', { method: 'DELETE' });
      } catch {
        /* aborted */
      }
    });

    assert.equal(blocked.length, 2);
    assert.deepEqual(blocked.map((request) => request.method).sort(), ['DELETE', 'POST']);
  } finally {
    await browser.close();
  }
});

test('a context-level guard allows non-destructive requests, and installing it twice is a no-op', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    let blockedCount = 0;
    const options = {
      allowDestructive: false,
      onBlocked: () => {
        blockedCount += 1;
      },
    };

    await installDestructiveActionGuard(context, options);
    await installDestructiveActionGuard(context, options); // idempotent — must not double-block

    const page = await pageServedFrom(context);
    await page.evaluate(async () => {
      try {
        await fetch('https://app.test/api/cart', { method: 'GET' });
      } catch {
        /* real network attempt, may fail for unrelated DNS reasons */
      }
    });
    assert.equal(blockedCount, 0, 'a GET must never reach onBlocked');

    await page.evaluate(async () => {
      try {
        await fetch('https://app.test/api/cart', { method: 'POST' });
      } catch {
        /* aborted */
      }
    });
    assert.equal(blockedCount, 1, 'a POST must be blocked exactly once, not twice from the duplicate install');
  } finally {
    await browser.close();
  }
});

test('only the safe methods pass by default: every other method is blocked, whatever its name', () => {
  const options = { allowDestructive: false };
  // QUERY (RFC 10008) is safe by definition: a read that carries its criteria in the body.
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'QUERY', 'get', ' Head ', 'query']) {
    assert.equal(evaluateSafetyRequest(method, 'https://app.test/x', options).blocked, false, method);
  }
  for (const method of [
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'PROPFIND',
    'MKCOL',
    'MOVE',
    'COPY',
    'LOCK',
    'PURGE',
    'MADEUP',
    'post',
  ]) {
    const decision = evaluateSafetyRequest(method, 'https://app.test/x', options);
    assert.equal(decision.blocked, true, method);
    assert.equal(decision.reason, 'method');
  }
});

test('a request with a method no list named is stopped in the browser too', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const blocked: Array<{ method: string; url: string }> = [];
    await installDestructiveActionGuard(context, {
      allowDestructive: false,
      onBlocked: (request) => blocked.push(request),
    });
    const page = await pageServedFrom(context);
    await page.evaluate(async () => {
      for (const method of ['MOVE', 'PROPFIND', 'PURGE']) {
        try {
          await fetch('https://app.test/files/a', { method });
        } catch {
          // The guard aborts the request; the page sees a network error.
        }
      }
    });
    assert.deepEqual(
      blocked.map((request) => request.method),
      ['MOVE', 'PROPFIND', 'PURGE'],
    );
  } finally {
    await browser.close();
  }
});

test('allowDestructive disables default method blocking but preserves explicit URL blocks', () => {
  const options = {
    allowDestructive: true,
    config: {
      block: ['https://app.test/api/admin/**'],
      allow: ['https://app.test/api/admin/health'],
    },
  };

  assert.equal(evaluateSafetyRequest('POST', 'https://app.test/api/admin/users', options).blocked, true);
  assert.equal(evaluateSafetyRequest('GET', 'https://app.test/api/admin/health', options).blocked, false);
  assert.equal(evaluateSafetyRequest('POST', 'https://app.test/api/orders', options).blocked, false);
});

// Page routes run before the context guard; a network simulation arm that passed requests through with
// route.continue()/route.fetch() would send a blocked request without the guard ever seeing it.
test('network simulation arms cannot send a request the context guard blocks', async () => {
  const serverHits: string[] = [];
  const server = createServer((req, res) => {
    serverHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<h1>ok</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const blocked: Array<{ method: string; url: string }> = [];
    const verboseLogs: string[] = [];
    const logger = {
      verbose: (message: string) => verboseLogs.push(message),
      debug: () => {},
    } as unknown as import('../../../src/logging/logger.js').Logger;
    const safety = {
      allowDestructive: false,
      logger,
      onBlocked: (request: { method: string; url: string }) => blocked.push(request),
    };
    await installDestructiveActionGuard(context, safety);
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    const post = (path: string) =>
      page.evaluate(async (url) => {
        try {
          await fetch(url, { method: 'POST' });
          return 'sent';
        } catch {
          return 'failed';
        }
      }, `${origin}${path}`);

    await simulateLatency(page, '**/latency', 0);
    assert.equal(await post('/latency'), 'failed');

    await simulateFailure(page, '**/timeout', 'timeout', safety);
    assert.equal(await post('/timeout'), 'failed');

    assert.deepEqual(serverHits, ['GET /'], 'no blocked POST may reach the server');
    assert.deepEqual(
      blocked.map((request) => `${request.method} ${new URL(request.url).pathname}`),
      ['POST /latency', 'POST /timeout'],
    );
    assert.deepEqual(
      verboseLogs.map((message) => message.replace(origin, '')),
      ['Blocked destructive request: POST /latency', 'Blocked destructive request: POST /timeout'],
      'a block from the timeout arm is logged the same way as one from the context guard',
    );

    // An allowed request armed with `timeout` still genuinely reaches the server before its response is hidden.
    await simulateFailure(page, '**/allowed', 'timeout', safety);
    const allowed = await page.evaluate(async (url) => {
      try {
        await fetch(url);
        return 'sent';
      } catch {
        return 'failed';
      }
    }, `${origin}/allowed`);
    assert.equal(allowed, 'failed');
    assert.deepEqual(serverHits, ['GET /', 'GET /allowed']);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// Fixtures are page routes, which run before the context guard. A request for a captured URL
// with another method (a DELETE on a resource whose GET was captured) must still reach the guard.
test('response fixtures hand non-fixture requests on to the context guard instead of sending them', async () => {
  const serverHits: string[] = [];
  const server = createServer((req, res) => {
    serverHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<h1>ok</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const blocked: Array<{ method: string; url: string }> = [];
    await installDestructiveActionGuard(context, {
      allowDestructive: false,
      onBlocked: (request) => blocked.push(request),
    });
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    await installResponseFixtures(page, [
      {
        method: 'GET',
        url: `${origin}/api/orders/42`,
        status: 200,
        body: { status: 'fixture' },
      },
    ]);
    const call = (method: string, path: string) =>
      page.evaluate(
        async ([m, url]) => {
          try {
            const response = await fetch(url!, { method: m! });
            return `${response.status} ${await response.text()}`;
          } catch {
            return 'failed';
          }
        },
        [method, `${origin}${path}`],
      );

    assert.equal(await call('GET', '/api/orders/42'), '200 {"status":"fixture"}', 'the captured request is fulfilled');
    assert.equal(await call('DELETE', '/api/orders/42'), 'failed', 'a different method on the same URL is blocked');
    assert.equal(await call('POST', '/api/orders/7'), 'failed', 'a different URL on the same path is blocked');
    assert.equal(
      await call('GET', '/api/orders/7'),
      '200 <h1>ok</h1>',
      'a non-destructive miss still reaches the server',
    );

    assert.deepEqual(serverHits, ['GET /', 'GET /api/orders/7'], 'no blocked request may reach the server');
    assert.deepEqual(
      blocked.map((request) => `${request.method} ${new URL(request.url).pathname}`),
      ['DELETE /api/orders/42', 'POST /api/orders/7'],
    );
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
