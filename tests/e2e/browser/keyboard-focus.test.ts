import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';

const PAGE = `
  <button id="lose" onclick="this.remove()">Close</button>
  <button id="keep" onclick="this.remove(); setTimeout(() => document.querySelector('#title').focus(), 100)">Close too</button>
  <input id="title"><a id="leave" href="/next">Next</a>`;

test('keepsFocus tells a key that lost the focus from everything else that leaves none', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/**', (route) => {
      const body = new URL(route.request().url()).pathname === '/next' ? '<p>Next</p>' : PAGE;
      return route.fulfill({ contentType: 'text/html', body });
    });
    const act = (name: string, input: Record<string, unknown>) =>
      executeToolCall(page, { id: '1', name, input }, undefined, { checkTimeoutMs: 400 });
    const check = async () =>
      (await act('verifyExpectation', { expectationIndex: 1, assertion: 'keepsFocus' })).expectation!;
    const after = async (locator: string, key: string) => {
      await page.goto('https://app.test/');
      await act('pressKey', { locator, key });
      return check();
    };
    assert.equal((await after('#lose', 'Enter')).status, 'violated');
    assert.equal((await check()).status, 'violated', 'another check in between changes nothing');
    assert.equal((await after('#keep', 'Enter')).status, 'met', 'the page may take a moment to move it');

    assert.match((await after('body', 'Escape')).detail, /No element had the focus/);
    assert.match((await after('#leave', 'Tab')).detail, /Tab, which leaves the page/);
    assert.match((await after('#leave', 'Enter')).detail, /opened another page/);
    await after('#lose', 'Enter');
    await act('click', { locator: '#title' });
    const clicked = await check();
    assert.equal(clicked.status, 'unknown');
    assert.match(clicked.detail, /was not a key/);
  } finally {
    await browser.close();
  }
});

test('a key for the focused element says soon and plainly that nothing has the focus', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    const press = (key: string) =>
      executeToolCall(page, { id: '1', name: 'pressKey', input: { locator: ':focus', key } });
    const started = Date.now();
    await assert.rejects(
      press('Tab'),
      /^Error: pressKey: the focus is on no element, so nothing on the page can receive Tab/,
    );
    assert.ok(Date.now() - started < 3000);
    await page.evaluate(() => setTimeout(() => document.querySelector<HTMLElement>('#title')!.focus(), 300));
    assert.match((await press('a')).snapshot, /Keyboard: the focus stayed on input/, 'a focus still on its way counts');
  } finally {
    await browser.close();
  }
});
