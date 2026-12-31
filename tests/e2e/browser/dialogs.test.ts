import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { executeToolCall, type ToolCallResult } from '../../../src/agent/tools.js';
import { createBrowserLifecycle, BrowserTracker } from '../../../src/execution/browser-lifecycle.js';

const PAGE = `
  <h1>Tasks</h1><ul id="list"></ul>
  <button id="finish" onclick="alert('Cannot finish:\\n assign an owner first')">Finish</button>
  <button id="void" onclick="if (confirm('Void invoice?')) add('voided')">Void</button>
  <button id="delete" onclick="if (confirm('Delete?')) alert('Refused: the item is locked')">Delete</button>
  <button id="new" onclick="const name = prompt('Name of the task?', 'Untitled'); if (name) add(name)">New</button>
  <button id="late" onclick="setTimeout(() => confirm('Still there?'), 900)">Late</button>
  <input id="draft"><a id="leave" href="/next">Leave</a>
  <script>
    function add(text) { document.querySelector('#list').append(Object.assign(document.createElement('li'), { textContent: text })); }
    addEventListener('beforeunload', (event) => { if (document.querySelector('#draft').value) event.preventDefault(); });
  </script>`;

type Act = (name: string, input?: Record<string, unknown>) => Promise<ToolCallResult>;

function serve(context: BrowserContext): Promise<void> {
  return context
    .route('https://app.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: new URL(route.request().url()).pathname === '/next' ? '<h1>Next</h1>' : PAGE,
      }),
    )
    .then(() => undefined);
}

async function onPage(run: (act: Act, page: Page) => Promise<void>): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await serve(context);
    const page = await context.newPage();
    await page.goto('https://app.test/');
    const browserLifecycle = createBrowserLifecycle({
      browserEngine: 'chromium',
      browsers: new BrowserTracker(),
      prepareContext: serve,
    });
    await run(
      (name, input = {}) =>
        executeToolCall(page, { id: '1', name, input }, undefined, { checkTimeoutMs: 400, browserLifecycle }),
      page,
    );
  } finally {
    await browser.close();
  }
}

const said = (value: string) => ({ expectationIndex: 1, assertion: 'dialogSaid', value });
const listed = (page: Page) => page.locator('#list li').allTextContents();

test('every dialog is told with its answer, and one nobody prepared for commits to nothing', () =>
  onPage(async (act, page) => {
    const refused = await act('click', { locator: '#finish' });
    assert.match(refused.snapshot, /\n\nBrowser dialog: the page said "Cannot finish: assign an owner first"\.$/);
    assert.deepEqual(refused.dialogs, [
      { type: 'alert', message: 'Cannot finish: assign an owner first', accepted: true },
    ]);

    const cancelled = await act('click', { locator: '#void' });
    assert.match(cancelled.snapshot, /asked "Void invoice\?" and got the answer Cancel\. This was not your choice/);
    assert.deepEqual(await listed(page), []);

    assert.equal((await act('hover', { locator: 'h1' })).dialogs, undefined, 'a dialog is told once');
  }));

test('a prepared answer holds for every dialog of the next action and for no other', () =>
  onPage(async (act, page) => {
    await act('handleDialog', { behavior: 'accept' });
    const both = await act('click', { locator: '#delete' });
    assert.deepEqual(
      both.dialogs?.map(({ message, accepted }) => [message, accepted]),
      [
        ['Delete?', true],
        ['Refused: the item is locked', true],
      ],
    );
    assert.doesNotMatch(both.snapshot, /not your choice/);

    await act('handleDialog', { behavior: 'accept' });
    const unused = await act('waitFor', { locator: 'h1' });
    assert.match(unused.snapshot, /No browser dialog opened during this action, so the answer prepared/);
    await act('click', { locator: '#void' });
    assert.deepEqual(await listed(page), []);
  }));

test('a prompt gets the prepared text, or keeps what the page filled in', () =>
  onPage(async (act, page) => {
    await act('handleDialog', { behavior: 'accept', text: 'Buy milk' });
    assert.match((await act('click', { locator: '#new' })).snapshot, /"Name of the task\?" and got "Buy milk"\./);
    await act('handleDialog', { behavior: 'accept' });
    await act('click', { locator: '#new' });
    await act('handleDialog', { behavior: 'dismiss' });
    await act('click', { locator: '#new' });
    assert.deepEqual(await listed(page), ['Buy milk', 'Untitled']);
  }));

test('a page that asks about unsaved changes is left, which is told, unless the answer is to stay', () =>
  onPage(async (act, page) => {
    await act('fill', { locator: '#draft', value: 'text' });
    await act('handleDialog', { behavior: 'dismiss' });
    assert.match((await act('click', { locator: '#leave' })).snapshot, /the answer was to stay/);
    assert.equal(new URL(page.url()).pathname, '/');
    const left = await act('click', { locator: '#leave' });
    assert.equal(new URL(page.url()).pathname, '/next');
    assert.match(left.snapshot, /asked "Leave site\? Changes you made may not be saved\." and the answer was to leave/);
    assert.equal(
      (await act('verifyExpectation', said('Changes you made may not be saved'))).expectation!.status,
      'met',
    );
  }));

test('a dialog opened by a failed action or after the action is not lost', () =>
  onPage(async (act, page) => {
    await act('hover', { locator: 'h1' });
    await page.evaluate(() => alert('While nobody looked'));
    await assert.rejects(act('click', { locator: '' }), /Browser dialog: the page said "While nobody looked"/);
    await act('click', { locator: '#late' });
    await page.waitForTimeout(600);
    assert.match((await act('hover', { locator: 'h1' })).snapshot, /"Still there\?" and got the answer Cancel/);
  }));

test('dialogSaid looks at every dialog of the flow, also from a context before', () =>
  onPage(async (act) => {
    const check = async (value: string) => (await act('verifyExpectation', said(value))).expectation!;
    assert.match((await check('assign')).detail, /There was none/);
    await act('click', { locator: '#finish' });
    assert.equal((await check('assign an owner')).status, 'met');
    const wrong = await check('is locked');
    assert.equal(wrong.status, 'violated');
    assert.match(wrong.detail, /They said: "Cannot finish: assign an owner first"/);
    assert.equal((await check('')).status, 'unknown');

    const { activePage } = await act('openInNewTab');
    const there = await executeToolCall(activePage!, {
      id: '2',
      name: 'verifyExpectation',
      input: said('assign an owner'),
    });
    assert.equal(there.expectation!.status, 'met');
  }));
