import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright';
import { apiRequest } from '../../../src/browser/network-simulation.js';

async function withApp(run: (page: import('playwright').Page, origin: string) => Promise<void>): Promise<void> {
  const app = createServer((req, res) => {
    res.setHeader('content-type', req.url === '/' ? 'text/html' : 'text/plain; charset=utf-8');
    res.end(req.url === '/' ? '<h1>app</h1>' : req.url === '/czech' ? 'ž'.repeat(5000) : 'small');
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const page = await browser.newPage();
    await page.goto(`${origin}/`);
    await run(page, origin);
  } finally {
    await browser.close();
    app.closeAllConnections();
    app.close();
  }
}

test('the size of a cut body is counted in bytes, not characters, and a short body is shown whole', async () => {
  await withApp(async (page, origin) => {
    const long = await apiRequest(page, 'GET', `${origin}/czech`);
    assert.match(long.snapshot, /\[truncated, 10000 bytes total\]$/);
    const short = await apiRequest(page, 'GET', `${origin}/small`);
    assert.match(short.snapshot, /\nsmall$/);
  });
});
