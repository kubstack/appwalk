import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { arrive, openStartPage } from '../../../src/browser/open-page.js';
import { listen } from '../scripted-model.js';

test('a start page is opened again after a broken connection, but not without end', async () => {
  let toBreak = 0;
  const app = createServer((req, res) => {
    if (req.url !== '/') return res.end();
    if (toBreak-- > 0) return req.socket.destroy();
    res.setHeader('content-type', 'text/html');
    res.end('<h1>Shop</h1>');
  });
  const url = `http://127.0.0.1:${await listen(app)}/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // The browser itself may ask again on a reused connection, so more is broken than one attempt can use up.
    toBreak = 2;
    await openStartPage(page, url, [200, 200]);
    assert.equal(await page.locator('h1').textContent(), 'Shop');

    toBreak = Infinity;
    await assert.rejects(openStartPage(page, url, [200, 200]), /ERR_(EMPTY_RESPONSE|CONNECTION)/);

    app.closeAllConnections();
    app.close();
    const started = Date.now();
    await assert.rejects(openStartPage(page, url, [20_000]), /ERR_CONNECTION_REFUSED/);
    assert.ok(Date.now() - started < 10_000, 'an application that is not running is not waited for');
  } finally {
    await browser.close();
    app.closeAllConnections();
    if (app.listening) app.close();
  }
});

test('a page opens although a part of it never answers, and a start page that does not answer is tried again', async () => {
  let toIgnore = 0;
  const app = createServer((req, res) => {
    if (req.url !== '/' || toIgnore-- > 0) return;
    res.setHeader('content-type', 'text/html');
    res.end('<h1>Shop</h1><img src="/never.png">');
  });
  const url = `http://127.0.0.1:${await listen(app)}/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(1_000);
    await arrive(page, (options) => page.goto(url, options), 200);
    assert.equal(await page.locator('h1').textContent(), 'Shop');

    toIgnore = 1;
    await openStartPage(page, url, [10]);
    assert.equal(await page.locator('h1').textContent(), 'Shop');
    toIgnore = Infinity;
    await assert.rejects(openStartPage(page, url, [10]), /Timeout 1000ms exceeded/);
  } finally {
    await browser.close();
    app.closeAllConnections();
    app.close();
  }
});
