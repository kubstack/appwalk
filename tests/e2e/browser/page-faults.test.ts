import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { simulateFailure } from '../../../src/browser/network-simulation.js';
import {
  detectPageFaults,
  lastingEmptyFault,
  observePageFaults,
  type PageFault,
} from '../../../src/browser/page-faults.js';
import { listen } from '../scripted-model.js';

// A fault counts as a confirmed bug, so a page that is fine must never have one.
const PAGES: Array<{ what: string; html: string; faults: PageFault[] }> = [
  { what: 'an ordinary page', html: '<nav>Menu</nav><main><h1>Labels</h1></main>', faults: [] },
  { what: 'a page wider than the screen', html: '<p style="width: 3000px">Wide</p>', faults: ['wide'] },
  {
    what: 'a long name cut off by a page that cannot scroll',
    html: `<style>html { overflow-x: hidden }</style><p>${'long'.repeat(900)}</p>`,
    faults: ['wide'],
  },
  {
    what: 'a decoration and a closed menu beyond the edge of a page that cannot scroll',
    html: `<style>body { overflow-x: hidden }</style><h1>Shop</h1><div style="width: 3000px; height: 9px"></div>
      <nav style="position: absolute; left: 100%; width: 300px">Menu</nav>`,
    faults: [],
  },
  {
    what: 'a carousel on a page that cannot scroll',
    html: `<style>body { overflow-x: hidden }</style><h1>Shop</h1><div style="width: 3000px; height: 9px"></div>
      <div style="overflow: hidden"><p style="width: 3000px">${'long'.repeat(900)}</p></div>`,
    faults: [],
  },
  {
    what: 'a wide table that scrolls in its own box',
    html: '<div style="overflow-x: auto"><p style="width: 3000px">Wide</p></div>',
    faults: [],
  },
  {
    what: 'an amount that is not a number',
    html: '<p>Your benefit is <b>$NaN</b> a month</p>',
    faults: ['broken-value'],
  },
  { what: 'an amount within a sentence', html: '<p>You save $NaN in NaN years.</p>', faults: ['broken-value'] },
  { what: 'a share and a time', html: '<p>NaN %</p><p>NaN:NaN</p>', faults: ['broken-value'] },
  { what: 'an object put into a text', html: '<p>Hello [object Object]!</p>', faults: ['broken-value'] },
  { what: 'a date that failed', html: '<td>Due</td><span>Invalid Date</span>', faults: ['broken-value'] },
  { what: 'a failed value in a field', html: '<input readonly value="NaN">', faults: ['broken-value'] },
  {
    what: 'texts about such values, and a form that refuses a date',
    html: `<p>In JavaScript, NaN is a number and Nan is a name.</p><code>NaN</code><pre>[object Object]</pre>
      <form><input value="31.2."><span>Invalid Date</span></form><p hidden>$NaN</p>`,
    faults: [],
  },
  {
    what: 'a value that fails only until its data come',
    html: '<p>$NaN</p><script>setTimeout(() => { document.querySelector("p").textContent = "$12" }, 400)</script>',
    faults: [],
  },
  { what: 'nothing at all', html: '<div id="app"></div>', faults: ['blank'] },
  {
    what: 'a menu and a floating help button around nothing',
    html: `<nav>Menu</nav><main><button style="position: fixed; right: 0; bottom: 0">?</button></main>`,
    faults: ['no-content'],
  },
  { what: 'a page without landmarks', html: '<div>Menu</div><div></div>', faults: [] },
  { what: 'an application in a fixed box', html: '<div style="position: fixed; inset: 0">Shop</div>', faults: [] },
  { what: 'only a picture', html: '<main><canvas width="50" height="50"></canvas></main>', faults: [] },
  { what: 'only a form', html: '<nav>Menu</nav><main><input></main>', faults: [] },
  {
    what: 'a spinner',
    html: `<style>@keyframes turn { to { rotate: 360deg } } i { display: block; width: 20px; height: 20px; animation: turn 1s infinite }</style><main><i></i></main>`,
    faults: [],
  },
  {
    what: 'content in a shadow root',
    html: `<main><my-app></my-app></main><script>document.querySelector('my-app').attachShadow({ mode: 'open' }).innerHTML = '<p>Shop</p>'</script>`,
    faults: [],
  },
  {
    what: 'text only a screen reader gets',
    html: `<nav>Menu</nav><main><p style="position: absolute; width: 1px; height: 1px; overflow: hidden">Page loaded</p></main>`,
    faults: ['no-content'],
  },
];

test('a page has a fault only when a user would see it', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const { what, html, faults } of PAGES) {
      await page.setContent(html);
      assert.deepEqual(await detectPageFaults(page), faults, what);
    }
    await page.goto(`data:text/plain,${'long'.repeat(900)}`);
    assert.deepEqual(await detectPageFaults(page), [], 'a text file is not a page');
  } finally {
    await browser.close();
  }
});

test('an empty page is a fault once content does not come and no message stays', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const later = (script: string) => `<script>setTimeout(() => { ${script} }, 800)</script>`;
    await page.setContent(
      `<nav>Menu</nav><main></main>${later(`document.querySelector('main').textContent = 'Shop'`)}`,
    );
    assert.equal(await lastingEmptyFault(page), undefined, 'content that comes late');
    await page.setContent(
      `<nav>Menu</nav><main></main><p role="alert">Not found</p>${later(`document.querySelector('p').remove()`)}`,
    );
    assert.equal(await lastingEmptyFault(page), 'no-content', 'a notification that closes itself');
  } finally {
    await browser.close();
  }
});

test('a page has a server error only when the application failed to make that page', async () => {
  const answers: Record<string, [status: number, type: string, body: string]> = {
    '/crash': [500, 'text/html', '<p style="width: 3000px">Oops</p>'],
    '/crash-text': [503, 'text/plain', 'Service Unavailable'],
    '/crash-json': [500, 'application/json', '{}'],
    '/missing': [404, 'text/html', '<h1>Not found</h1>'],
    '/shop': [200, 'text/html', `<h1>Shop</h1><script>fetch('/crash-json')</script>`],
  };
  const server = createServer((req, res) => {
    const [status, type, body] = answers[req.url!] ?? [404, 'text/plain', ''];
    res.writeHead(status, { 'content-type': type }).end(body);
  });
  const base = `http://127.0.0.1:${await listen(server)}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const faultsAt = async (path: string) => {
      await page.goto(base + path, { waitUntil: 'networkidle' });
      return observePageFaults(page);
    };
    const crash = (status: number) => [{ fault: 'server-error', detail: `The server answered HTTP ${status}.` }];
    assert.deepEqual(await faultsAt('/crash-text'), crash(503));
    assert.deepEqual(await faultsAt('/crash'), crash(500), 'its width comes from the same failure');
    await page.evaluate(() => history.pushState({}, '', '/elsewhere'));
    assert.deepEqual(await detectPageFaults(page), ['wide'], 'a page the application opened by itself');
    assert.deepEqual(await faultsAt('/missing'), [], 'a page that does not exist');
    assert.deepEqual(await faultsAt('/shop'), [], 'a failed request of a script');
    assert.deepEqual(await faultsAt('/crash-json'), [], 'an answer that is not a page');
    await simulateFailure(page, '**/shop', '500');
    assert.deepEqual(await faultsAt('/shop'), [], 'a failure staged by Appwalk');
  } finally {
    await browser.close();
    server.close();
  }
});
