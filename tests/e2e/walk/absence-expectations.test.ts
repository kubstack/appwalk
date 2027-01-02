import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { executeToolCall, verifyExpectation } from '../../../src/agent/tools.js';

// An absence check is evidence that something went away only if the thing it names was seen before. A presence check of
// something that was seen before and is gone does not tell by itself whether it was meant to go.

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

test('an absence check that failed while exploring holds in a repetition that never saw what it names', async () => {
  await withPage(async (page) => {
    const repeated = async (status: 'violated' | 'unknown', input: Record<string, unknown>) => {
      const check = { expectationIndex: 1, locator: '#row-1x', ...input } as Parameters<typeof verifyExpectation>[1];
      return statusOf(await verifyExpectation(page, check, 0, { explored: { ...check, status } }));
    };
    assert.equal(await repeated('violated', { assertion: 'hidden' }), 'met');
    assert.equal(await repeated('violated', { assertion: 'count', expectedCount: 0 }), 'met');
    assert.equal(await repeated('unknown', { assertion: 'hidden' }), 'unknown', 'nobody has ever seen it');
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
      usesEarlierPages: false,
    });
    assert.equal(result.expectation?.status, 'met');
  });
});

/** Shows a status for a moment. An empty one is in the page all along, as is a hidden one that names a failure. */
const PROCESSING = `<h1>Photos</h1><style>.failure { display: none }</style><p class="failure">Failed</p>
  <button onclick="const s = document.createElement('p'); s.role = 'status'; s.textContent = 'Processing 10%'; document.body.append(s); setTimeout(() => s.remove(), 1500)">Process</button>
  <p id="total">3 items</p><a onclick="document.querySelector('#total').textContent = '2 items'">Remove one</a>`;

async function withProcessed(run: (page: Page) => Promise<void>): Promise<void> {
  await withPage(async (page) => {
    await page.setContent(PROCESSING);
    await executeToolCall(page, { id: 'a', name: 'click', input: { locator: 'role=button' } });
    // The agent's next turn takes a while; by then the status is gone.
    await page.locator('role=status').waitFor({ state: 'detached' });
    await run(page);
  });
}

test('a check of an element that was shown and is gone is left to the agent, which says whether it should have stayed', async () => {
  await withProcessed(async (page) => {
    for (const input of [
      { assertion: 'visible', locator: 'role=status' },
      { assertion: 'containsText', locator: 'role=status', value: 'Processing' },
    ]) {
      const { expectation } = await check(page, input);
      assert.equal(expectation?.status, 'unknown', input.assertion);
      assert.match(expectation!.detail, /earlier in this flow and is gone.*appeared.*stayed/);
    }
    const appeared = (await check(page, { assertion: 'appeared', locator: 'role=status' })).expectation!;
    assert.deepEqual(
      [appeared.status, appeared.shownAfter, appeared.matchedText],
      ['met', 1, ['Processing 10%']],
      appeared.detail,
    );
    assert.equal(statusOf(await check(page, { assertion: 'stayed', locator: 'role=status' })), 'violated');
    assert.equal(await page.locator('[data-appwalk-shown]').count(), 0, 'the application is left as it is');
  });
});

test('what no user saw did not appear, and what is wrong now is not excused by how it was', async () => {
  await withProcessed(async (page) => {
    const never = [
      { assertion: 'visible', locator: '.failure' },
      { assertion: 'appeared', locator: '.failure' },
      { assertion: 'appeared', locator: 'frame=iframe >> role=status' },
      { assertion: 'containsText', locator: 'role=status', value: 'Uploading' },
    ];
    for (const input of never) assert.equal(statusOf(await check(page, input)), 'violated', JSON.stringify(input));
    assert.equal(statusOf(await check(page, { assertion: 'stayed', locator: '.failure' })), 'unknown');
    await executeToolCall(page, { id: 'b', name: 'click', input: { locator: 'text="Remove one"' } });
    const total = { assertion: 'containsText', locator: '#total', value: '3 items' };
    assert.equal(statusOf(await check(page, total)), 'violated', 'the element is there, with another text');
    assert.equal(statusOf(await check(page, { assertion: 'stayed', locator: '#total' })), 'met');
  });
});
