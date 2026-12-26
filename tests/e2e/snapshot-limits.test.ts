import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import {
  captureSnapshot,
  MAX_ACCESSIBILITY_TREE_CHARS,
  truncateAccessibilityTree,
} from '../../src/browser/snapshot.js';

test('a list of controls cut at the limit says how many were left out', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const buttons = Array.from({ length: 95 }, (_, index) => `<button id="b${index}">Item ${index}</button>`).join('');
    const frames = Array.from({ length: 23 }, (_, index) => `<iframe title="Frame ${index}"></iframe>`).join('');
    await page.setContent(`<main>${buttons}${frames}</main>`);
    const snapshot = await captureSnapshot(page);
    assert.match(snapshot, /\.\.\. 15 more interactive elements are on the page and not listed/);
    assert.match(snapshot, /\.\.\. 3 more frames are on the page and not listed/);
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
