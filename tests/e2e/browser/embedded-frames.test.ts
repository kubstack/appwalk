import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';
import { watchBrowserMessages } from '../../../src/browser/browser-message.js';
import { withOnlyFrames } from '../../../src/browser/frame-sections.js';
import { captureSnapshot } from '../../../src/browser/snapshot.js';
import { shortenPage } from '../../../src/chat/page-update.js';
import { pageObservation } from '../../../src/agent/loop-helpers.js';

const CARD = `<form id="form"><label>Card <input name="card" required></label> <button>Pay</button></form><p id="answer" role="alert"></p>
  <script>form.onsubmit = (event) => { event.preventDefault(); answer.textContent = form.card.value === '1' ? 'Your card was declined' : 'Your order has been placed'; }</script>`;
const LIST = `<ul><li id="row">Note one <button onclick="row.remove()">Delete</button></li></ul>
  <button id="lose" onclick="this.remove()">Close</button><button id="pass" onclick="this.remove(); field.focus()">Go on</button><input id="field">`;

let server: Server;
let browser: Browser;
/** The same pages under two names, so that a frame can come from another site. */
let app: string;
let other: string;

before(async () => {
  const documents: Record<string, string> = {
    '/card': CARD,
    '/list': LIST,
    '/ad': `<p id="text"></p><script>let count = 0; setInterval(() => { text.textContent = 'Offer ' + (count += 1); }, 20)</script>`,
    '/long': `<ul>${Array.from({ length: 900 }, (_, index) => `<li>Row number ${index}</li>`).join('')}</ul>`,
  };
  server = createServer((request, response) => {
    if (request.url === '/silent') return;
    response.setHeader('content-type', 'text/html');
    const nested = `<p>Outer</p><iframe title="Card" src="${other}/card"></iframe>`;
    response.end(request.url === '/nested' ? nested : (documents[request.url ?? ''] ?? '<h1>Shop</h1>'));
  }).listen(0);
  const { port } = server.address() as AddressInfo;
  app = `http://localhost:${port}`;
  other = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

async function withFrames(html: string, run: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  await watchBrowserMessages(context);
  const page = await context.newPage();
  await page.goto(app);
  await page.evaluate((markup) => document.body.insertAdjacentHTML('beforeend', markup), html);
  await page.waitForTimeout(300);
  await run(page);
  await context.close();
}

const act = (page: Page, name: string, input: Record<string, unknown>) =>
  executeToolCall(page, { id: '1', name, input }, undefined, { checkTimeoutMs: 400 });
const check = async (page: Page, input: Record<string, unknown>) =>
  (await act(page, 'verifyExpectation', { expectationIndex: 1, ...input })).expectation!;
/** What the chat is told of a page after another one. */
const update = (before: string, after: string) => {
  const observation = (snapshot: string) => pageObservation({ url: app, snapshot });
  return shortenPage(observation(after), /<page_content>\n([\s\S]*)\n<\/page_content>/.exec(observation(before))![1]);
};

test('an action in a frame of another site shows what it did, with a locator for each control in there', async () => {
  await withFrames(`<iframe title="Payment" src="${other}/card"></iframe>`, async (page) => {
    const start = await captureSnapshot(page);
    const locatorOf = (role: string) =>
      new RegExp(`- ${role} .*\\| locator: (frame=.+?)(?: \\||$)`, 'm').exec(start)![1]!;
    const [card, pay] = [locatorOf('textbox'), locatorOf('button')];
    assert.match(card, /^frame=iframe\[title="Payment"\] >> /);

    const refused = await act(page, 'click', { locator: pay });
    assert.match(
      refused.snapshot,
      /^Browser message: ".+" at the field "Card" in frame=iframe\[title="Payment"\]\. The/m,
    );
    const filled = await act(page, 'fill', { locator: card, value: '1' });
    assert.doesNotMatch(filled.snapshot, /Browser message/);
    const declined = await act(page, 'click', { locator: pay });
    assert.match(
      update(filled.snapshot, declined.snapshot),
      /Inside frame=.*Payment[\s\S]*alert: Your card was declined/,
    );
    assert.equal(declined.usedFrame, 'frame=iframe[title="Payment"]');
    assert.match(update(declined.snapshot, declined.snapshot), /^The page is unchanged/);
  });
});

test('frames in frames, frames with one title and sandboxed ones are told apart and can be used', async () => {
  const twins = `<iframe title="Same" src="/card"></iframe><iframe title="Same" src="/card" sandbox="allow-scripts allow-forms"></iframe>`;
  await withFrames(`<iframe title="Outer" src="/nested" width="500" height="300"></iframe>${twins}`, async (page) => {
    const paths = [
      'frame=iframe[title="Outer"] >> frame=iframe[title="Card"]',
      'frame=:nth-match(iframe, 2)',
      'frame=:nth-match(iframe, 3)',
    ];
    for (const path of paths) {
      await act(page, 'fill', { locator: `${path} >> [name="card"]`, value: '1' });
      const { snapshot, usedFrame } = await act(page, 'click', { locator: `${path} >> role=button` });
      assert.equal(usedFrame, path);
      assert.match(withOnlyFrames(snapshot, [path]), /declined/);
      assert.equal(snapshot.split('alert: Your card was declined').length - 1, paths.indexOf(path) + 1);
    }
  });
});

test('a frame is known by one name, however the step named it', async () => {
  await withFrames(`<iframe id="till" title="Payment" src="/card"></iframe>`, async (page) => {
    const { usedFrame } = await act(page, 'click', { locator: 'frame=#till >> role=button' });
    assert.equal(usedFrame, 'frame=iframe[title="Payment"]');
  });
});

test('hidden and tiny frames are not read, and one that never answers does not hold up the walk', async () => {
  const unseen = `<iframe title="Hidden" src="/card" style="display: none"></iframe><iframe title="Pixel" src="/card" width="1" height="1"></iframe>`;
  await withFrames(`${unseen}<iframe title="Silent" src="/silent"></iframe>`, async (page) => {
    await captureSnapshot(page);
    const started = Date.now();
    const snapshot = await captureSnapshot(page);
    assert.ok(Date.now() - started < 1_200, `took ${Date.now() - started} ms`);
    assert.match(snapshot, /title="Hidden".*not visible/);
    assert.doesNotMatch(snapshot, /Inside .*(?:Hidden|Pixel)/);
    assert.match(snapshot, /Inside .*Silent.*\n\(it did not answer/);
  });
});

test('a long frame is cut, so that the page and the other frames are still told', async () => {
  await withFrames(
    `<iframe title="Long" src="/long"></iframe><iframe title="Payment" src="/card"></iframe>`,
    async (page) => {
      const snapshot = await captureSnapshot(page);
      assert.ok(snapshot.length < 19_000, String(snapshot.length));
      assert.match(snapshot, /Row number 0[\s\S]*\[cut: \d+ more characters of this frame\]/);
      assert.match(snapshot, /textbox "Card" \| locator: frame=iframe\[title="Payment"\]/);
    },
  );
});

test('what went away in a frame is known from the pages before', async () => {
  await withFrames(`<iframe title="Notes" sandbox="allow-scripts" src="/list"></iframe>`, async (page) => {
    const inNotes = (locator: string) => `frame=iframe[title="Notes"] >> ${locator}`;
    await act(page, 'click', { locator: inNotes('role=button[name="Delete"]') });
    assert.equal((await check(page, { assertion: 'hidden', locator: inNotes('text="Note one"') })).status, 'met');
    assert.equal((await check(page, { assertion: 'appeared', locator: inNotes('#row') })).status, 'violated');
    assert.equal((await check(page, { assertion: 'stayed', locator: inNotes('#row') })).status, 'violated');
    assert.equal((await check(page, { assertion: 'hidden', locator: inNotes('text="Note two"') })).status, 'unknown');
  });
});

test('keepsFocus sees that a key in a frame lost the focus, and where it went instead', async () => {
  const frames = `<iframe title="A" src="/list"></iframe><iframe title="B" src="/list"></iframe>`;
  await withFrames(frames, async (page) => {
    const press = (id: string) => act(page, 'pressKey', { locator: `frame=iframe[title="A"] >> #${id}`, key: 'Enter' });
    assert.match((await press('pass')).snapshot, /Keyboard: the focus is now on input/);
    assert.equal((await check(page, { assertion: 'keepsFocus' })).status, 'met');
    assert.match((await press('lose')).snapshot, /Keyboard: the focus is on no element/);
    assert.equal((await check(page, { assertion: 'keepsFocus' })).status, 'violated');
    await page.frameLocator('iframe[title="B"]').locator('#field').focus();
    assert.equal((await check(page, { assertion: 'keepsFocus' })).status, 'met', 'another frame took it over');
  });
});
