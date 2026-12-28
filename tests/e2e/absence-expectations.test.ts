import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { executeToolCall, verifyExpectation } from '../../src/agent/tools.js';

// An absence check is evidence that something went away only if the thing it names was seen before.

const PAGE = `<ul><li id="row-1">Item 1 <button id="remove" onclick="document.getElementById('row-1').remove()">Remove</button></li></ul>`;

async function withPage(run: (page: Page) => Promise<void>): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await run(page);
  } finally {
    await browser.close();
  }
}

const check = (page: Page, input: Record<string, unknown>) =>
  executeToolCall(page, { id: 'c', name: 'verifyExpectation', input: { expectationIndex: 1, ...input } });
const statusOf = (result: Awaited<ReturnType<typeof check>>) => result.expectation?.status;

test('an absence check on a locator that never matched is unknown, not met', async () => {
  await withPage(async (page) => {
    const hidden = await check(page, { assertion: 'hidden', locator: '#row-1x' });
    assert.equal(statusOf(hidden), 'unknown');
    assert.match(hidden.expectation!.detail, /matched nothing at any point in this flow/);
    assert.equal(statusOf(await check(page, { assertion: 'count', locator: '#row-1x', expectedCount: 0 })), 'unknown');
  });
});

test('an absence check passes once the locator was seen present, by a check or by an action on it', async () => {
  await withPage(async (page) => {
    assert.equal(statusOf(await check(page, { assertion: 'visible', locator: '#row-1' })), 'met');
    await executeToolCall(page, { id: 'a', name: 'click', input: { locator: '#remove' } });
    assert.equal(statusOf(await check(page, { assertion: 'hidden', locator: '#row-1' })), 'met');
    assert.equal(statusOf(await check(page, { assertion: 'count', locator: '#row-1', expectedCount: 0 })), 'met');
  });
  await withPage(async (page) => {
    await executeToolCall(page, { id: 'a', name: 'click', input: { locator: '#remove' } });
    assert.equal(
      statusOf(await check(page, { assertion: 'hidden', locator: '#remove' })),
      'met',
      'the control that was clicked was there',
    );
  });
});

test('an absence check finds what it names in the pages the flow went through', async () => {
  await withPage(async (page) => {
    await executeToolCall(page, { id: 'a', name: 'click', input: { locator: 'role=button >> nth=0' } });
    const gone = (locator: string) => check(page, { assertion: 'count', locator, expectedCount: 0 });
    assert.equal(statusOf(await gone('li:has-text("Item 1")')), 'met', 'no step used this locator');
    assert.equal(statusOf(await gone('role=button[name="Remove"]')), 'met');
    assert.equal(statusOf(await gone('li:has-text("Item 2")')), 'unknown', 'it was on no page');
  });
});

test('an absence check on an element that is present when checked counts it as seen, and reports it violated', async () => {
  await withPage(async (page) => {
    assert.equal(statusOf(await check(page, { assertion: 'hidden', locator: '#row-1' })), 'violated');
  });
});

test('an element that appears while a check waits for it counts as seen once the check is met', async () => {
  await withPage(async (page) => {
    await page.setContent(
      `<button id="add" onclick="setTimeout(() => { const s = document.createElement('p'); s.id = 'toast'; s.textContent = 'Added'; document.body.append(s); setTimeout(() => s.remove(), 1000); }, 1500)">Add</button>`,
    );
    await executeToolCall(page, { id: 'a', name: 'click', input: { locator: '#add' } });
    assert.equal(await page.locator('#toast').count(), 0, 'the toast is not there yet when the check starts');
    assert.equal(statusOf(await check(page, { assertion: 'visible', locator: '#toast' })), 'met');
    // The agent's next turn takes a while; by then the toast is gone.
    await page.locator('#toast').waitFor({ state: 'detached' });
    assert.equal(statusOf(await check(page, { assertion: 'hidden', locator: '#toast' })), 'met');
  });
});

test('what one browser context saw does not carry over to another', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const first = await browser.newPage();
    await first.setContent(PAGE);
    await check(first, { assertion: 'visible', locator: '#row-1' });
    const second = await browser.newPage();
    await second.setContent('<p>empty</p>');
    assert.equal(statusOf(await check(second, { assertion: 'hidden', locator: '#row-1' })), 'unknown');
  } finally {
    await browser.close();
  }
});

test('a caller that opts out of the presence requirement gets the plain absence check', async () => {
  await withPage(async (page) => {
    const result = await verifyExpectation(page, { expectationIndex: 1, assertion: 'hidden', locator: '#row-1x' }, 0, {
      requirePriorPresence: false,
    });
    assert.equal(result.expectation?.status, 'met');
  });
});
