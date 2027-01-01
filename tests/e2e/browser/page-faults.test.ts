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

/** A text in a box too narrow for it, which may break anywhere. */
function narrow(text: string, style = ''): string {
  return `<div style="width: 60px; font: 16px Arial; overflow-wrap: anywhere; ${style}">${text}</div>`;
}

const ROWS = '<p>A row</p>'.repeat(200);
const WIDE_ROW = '<p style="width: 3000px">A row that is too wide, with a button at its end</p>';
const WIDE_TABLE = `<table style="width: 3000px">${'<tr><td>Name<td>Status</tr>'.repeat(200)}</table>`;

/** An application whose header stays in view, with a main area that has a box of its own. */
function shell(main: string, style: string): string {
  return `<style>body { margin: 0; height: 100vh; display: flex; flex-direction: column; overflow: hidden }</style>
    <header>Shop</header><main style="flex: 1; min-height: 0; ${style}">${main}</main>`;
}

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
  { what: 'a main area that scrolls sideways', html: shell(WIDE_ROW + ROWS, 'overflow: auto'), faults: ['wide'] },
  {
    what: 'a main area that scrolls sideways while the page scrolls down',
    html: `<main style="overflow: auto">${WIDE_ROW}${ROWS}</main>`,
    faults: ['wide'],
  },
  {
    what: 'a box around the title that scrolls sideways',
    html: shell(`<div style="height: 100%; overflow: auto"><h1>Rows</h1>${WIDE_ROW}${ROWS}</div>`, 'overflow: hidden'),
    faults: ['wide'],
  },
  {
    what: 'a long name cut off by a main area that only scrolls down',
    html: shell(`<p>${'long'.repeat(900)}</p>${ROWS}`, 'overflow: hidden auto'),
    faults: ['wide'],
  },
  {
    what: 'a closed menu beyond the edge of a main area that only scrolls down',
    html: shell(
      `<h1>Shop</h1>${ROWS}<nav style="position: absolute; left: 100%; top: 0; width: 300px">Menu</nav>`,
      'position: relative; overflow: hidden auto',
    ),
    faults: [],
  },
  {
    what: 'a wide table and a carousel in boxes of their own in a main area that scrolls',
    html: shell(
      `<h1>Shop</h1><div style="overflow: auto">${WIDE_TABLE}</div><div style="overflow: auto">${WIDE_ROW}</div>`,
      'overflow: auto',
    ),
    faults: [],
  },
  { what: 'a main area that is a wide table', html: shell(WIDE_TABLE, 'overflow: auto'), faults: [] },
  {
    what: 'a board whose columns scroll by themselves',
    html: shell(
      `<div style="display: flex; height: 100%">${`<section style="flex: none; width: 600px; overflow: auto">${ROWS}</section>`.repeat(4)}</div>`,
      'overflow: auto hidden',
    ),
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
  { what: 'a price broken in the middle', html: narrow('$1,234.56'), faults: ['broken-word'] },
  { what: 'a price with a unit', html: narrow('$15.49/month', 'width: 40px'), faults: ['broken-word'] },
  { what: 'a word broken in the middle', html: narrow('Subscription,'), faults: ['broken-word'] },
  {
    what: 'a word in a table that leaves it no room',
    html: `<table style="width: 60px; table-layout: fixed; word-break: break-all"><td>Monthly<td>Yearly</table>`,
    faults: ['broken-word'],
  },
  {
    what: 'texts that break where they may',
    html: ['well-known fact', '2026-12-29', '$10 / year', 'Sub&shy;scrip&shy;tion']
      .map((text) => narrow(text))
      .join(''),
    faults: [],
  },
  {
    what: 'texts that have to break somewhere',
    html: [
      'christopher.montgomery@example.com',
      'https://example.com/pricing',
      '9f8e7d6c5b4a39281706',
      'getElementById',
      'Rechtsschutzversicherungsgesellschaften',
      'これは日本語の長い文章です',
      'กรุงเทพมหานคร',
      '<code>Subscription</code>',
    ]
      .map((text) => narrow(text))
      .join(''),
    faults: [],
  },
  { what: 'a word the browser may hyphenate', html: narrow('Subscription', 'hyphens: auto'), faults: [] },
  {
    what: 'a word too large for a phone',
    html: narrow('Subscription', 'font-size: 120px; width: 600px'),
    faults: [],
  },
  {
    what: 'signs written from top to bottom',
    html: narrow('SALE', 'width: 1px') + narrow('Subscription', 'writing-mode: vertical-rl; height: 40px'),
    faults: [],
  },
  {
    what: 'a large first letter',
    html: `<style>p::first-letter { font-size: 80px } p + p::first-letter { float: left }</style><p>Once upon</p><p>Once upon</p>`,
    faults: [],
  },
  {
    what: 'words a user does not see',
    html:
      narrow('Subscription', 'visibility: hidden') +
      narrow('Subscription', 'width: 1px; height: 1px; overflow: hidden; position: absolute') +
      `<nav style="width: 0; overflow: hidden">${narrow('Subscription', 'width: 20px')}</nav>` +
      `<nav style="height: 0; overflow: hidden">${narrow('Subscription')}</nav>` +
      narrow('Subscription', 'position: absolute; left: -999px'),
    faults: [],
  },
  {
    what: 'a menu that is just opening',
    html:
      narrow('Subscription') +
      `<script>setTimeout(() => { document.querySelector('div').style.width = 'auto' }, 400)</script>`,
    faults: [],
  },
  { what: 'nothing at all', html: '<div id="app"></div>', faults: ['blank'] },
  {
    what: 'a menu and a floating help button around nothing',
    html: `<nav>Menu</nav><main><button style="position: fixed; right: 0; bottom: 0">?</button></main>`,
    faults: ['no-content'],
  },
  {
    what: 'a page beside the one that was left, which a router keeps hidden',
    html: '<nav>Menu</nav><h1>Labels</h1><div style="display: none"><main><h1>Privacy</h1></main></div>',
    faults: [],
  },
  {
    what: 'an empty page beside a hidden one',
    html: '<nav>Menu</nav><main></main><div style="display: none"><main><h1>Privacy</h1></main></div>',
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
    what: 'content in an element without a box of its own',
    html: `<nav>Menu</nav><main><div style="display: contents; overflow: auto; opacity: 0"><h1>Orders</h1></div></main>`,
    faults: [],
  },
  {
    what: 'a whole page in an element without a box of its own',
    html: '<div style="display: contents; overflow: hidden"><nav>Menu</nav><main><h1>Orders</h1></main></div>',
    faults: [],
  },
  {
    what: 'a text right in an element without a box of its own',
    html: '<nav>Menu</nav><main><div style="display: contents">Orders</div></main>',
    faults: [],
  },
  {
    what: 'a text that runs out of a box of no height',
    html: '<nav>Menu</nav><main><div style="height: 0">Orders</div></main>',
    faults: [],
  },
  {
    what: 'texts hidden in an element without a box of its own',
    html: `<nav>Menu</nav><main><div style="display: contents"><p hidden>Orders</p>
      <div style="height: 0; overflow: hidden">Orders</div><p style="visibility: hidden">Orders</p></div></main>`,
    faults: ['no-content'],
  },
  {
    what: 'an empty main area without a box of its own',
    html: '<nav>Menu</nav><main style="display: contents"></main>',
    faults: ['no-content'],
  },
  {
    what: 'an empty main area without a box of its own on a page the router keeps hidden',
    html: '<nav>Menu</nav><h1>Labels</h1><div style="display: none"><main style="display: contents"></main></div>',
    faults: [],
  },
  {
    what: 'a broken value in an element without a box of its own',
    html: '<h1>Order</h1><div style="display: contents">$NaN</div>',
    faults: ['broken-value'],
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

test('a broken word is told by its parts', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    const detailOf = async (html: string) => {
      await page.setContent(`<meta name="viewport" content="width=device-width">${html}`);
      return (await observePageFaults(page))[0]?.detail;
    };
    const table = '<div style="width: 5ch; font: 16px monospace; overflow-wrap: anywhere">';
    assert.equal(
      await detailOf(`${table}$1,400</div>`),
      'On a screen 390 px wide, "$1,400" is broken into "$1,40" and "0".',
    );
    assert.equal(
      await detailOf(`${table}Subscription Yearly in use</div>`),
      'On a screen 390 px wide, "Subscription" is broken into "Subsc", "ripti" and "on". 1 more is broken too.',
    );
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
