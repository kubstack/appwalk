import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import {
  captureSnapshot,
  MAX_ACCESSIBILITY_TREE_CHARS,
  truncateAccessibilityTree,
} from '../../../src/browser/snapshot.js';

test('a list of controls cut at the limit says how many were left out', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const buttons = Array.from({ length: 95 }, (_, index) => `<button id="b${index}">Item ${index}</button>`).join('');
    const frames = Array.from({ length: 23 }, (_, index) => `<iframe title="Frame ${index}"></iframe>`).join('');
    await page.setContent(`<main>${buttons}${frames}</main>`);
    const snapshot = await captureSnapshot(page);
    assert.match(snapshot, /\.\.\. 15 more interactive elements are on the page, farther from what the screen shows/);
    assert.match(snapshot, /\.\.\. 3 more frames are on the page and not listed/);
  } finally {
    await browser.close();
  }
});

test('on a long page the list holds what the screen shows, and moves along as it is scrolled', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const rows = Array.from({ length: 200 }, (_, index) => `<p><button>Item ${index}.</button></p>`).join('');
    await page.setContent(`<main>${rows}</main><dialog><button>Accept.</button></dialog>`);
    const listed = async () => {
      const list = (await captureSnapshot(page)).split('Interactive elements:')[1]!;
      return [...list.matchAll(/^- button "([^"]+)\."/gm)].map((match) => match[1]!);
    };
    const first = await listed();
    assert.equal(first.length, 80);
    assert.deepEqual([first[0], first.at(-1)], ['Item 0', 'Item 79']);

    await page.evaluate(() => document.querySelector('dialog')!.showModal());
    assert.equal((await listed()).at(-1), 'Accept', 'an open dialog is on the screen, wherever the page keeps it');
    await page.evaluate(() => document.querySelector('dialog')!.close());

    await page.getByText('Item 150.').scrollIntoViewIfNeeded();
    const further = await listed();
    assert.ok(further.includes('Item 150') && !further.includes('Item 0'), further.join(', '));
    assert.deepEqual(
      further,
      [...further].sort((one, other) => Number(one.slice(5)) - Number(other.slice(5))),
      'in the order of the page',
    );
  } finally {
    await browser.close();
  }
});

test('elements that only look interactive do not use up the list', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const decoration = Array.from(
      { length: 90 },
      (_, index) => `<div role="presentation" id="p${index}">x</div><div tabindex="-1" id="t${index}">y</div>`,
    ).join('');
    await page.setContent(
      `<main>${decoration}<button id="real">Buy</button><div tabindex="0" id="focusable">z</div></main>`,
    );
    const snapshot = await captureSnapshot(page);
    assert.match(snapshot, /button "Buy"/);
    assert.match(snapshot, /\[id="focusable"\]/);
    assert.doesNotMatch(snapshot, /more interactive elements/);
    assert.doesNotMatch(snapshot, /\[id="[pt]\d+"\]/);
  } finally {
    await browser.close();
  }
});

test('the note on a cut accessibility tree counts the characters that were really left out', () => {
  const line = 'x'.repeat(99);
  const tree = Array.from({ length: Math.ceil(MAX_ACCESSIBILITY_TREE_CHARS / 100) + 50 }, () => line).join('\n');
  const result = truncateAccessibilityTree(tree);
  const kept = result.slice(0, result.indexOf('\n... [truncated'));
  const reported = Number(/truncated: (\d+) more characters/.exec(result)![1]);
  assert.equal(reported, tree.length - kept.length);
});
