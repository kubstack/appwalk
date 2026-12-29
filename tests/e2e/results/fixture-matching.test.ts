import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright';
import { installResponseFixtures } from '../../../src/response/install-fixtures.js';
import { defaultRedactor } from '../../../src/security/redaction.js';

// A fixture URL is stored redacted; a request URL is not. The requests below are the same call in
// different shapes, and every one of them must be answered by the fixture, not by the server.

const FIXTURE_REQUEST_PATHS = [
  '/api/search?q=shoes',
  '/api/search?q=a,b',
  '/api/search?q=shoes&session=abc123',
  '/api/search?q=a,b&token=xyz',
];

test('a captured response is applied to a request whose URL carries a sensitive query value', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"from":"server"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${origin}/`);
    await installResponseFixtures(
      page,
      FIXTURE_REQUEST_PATHS.map((path) => ({
        method: 'GET',
        url: defaultRedactor.url(`${origin}${path}`),
        status: 200,
        body: { from: 'fixture', path },
      })),
    );
    for (const path of FIXTURE_REQUEST_PATHS) {
      const body = await page.evaluate(async (url) => (await fetch(url)).json(), `${origin}${path}`);
      assert.deepEqual(body, { from: 'fixture', path }, path);
    }
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// The n-th request for a URL gets the response captured as its n-th occurrence. Occurrences 1 and 2 were
// not captured (too large, an error), so those requests reach the server; a request after the last repeats it.
test('requests get the response captured at their own position, and uncaptured positions reach the server', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('"server"');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${origin}/`);
    const url = `${origin}/api/cart`;
    await installResponseFixtures(page, [
      { method: 'GET', url, occurrence: 3, status: 200, body: 'third' },
      { method: 'GET', url, occurrence: 4, status: 200, body: 'fourth' },
    ]);
    const seen: unknown[] = [];
    for (let call = 0; call < 6; call += 1) seen.push(await page.evaluate(async (u) => (await fetch(u)).json(), url));
    assert.deepEqual(seen, ['server', 'server', 'third', 'fourth', 'fourth', 'fourth']);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
