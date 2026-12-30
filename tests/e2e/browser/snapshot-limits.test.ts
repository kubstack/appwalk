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

const listOf = (snapshot: string) => snapshot.split('Interactive elements:')[1]!.split('\n\nFrames:')[0]!;
const buttonsIn = (count: number, name: string) =>
  Array.from({ length: count }, (_, index) => `<button>${name} ${index}.</button>`).join('');

test('a long toolbar takes one line of the list, and its controls are reached through it', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const editor = `
      <div role="toolbar" aria-label="Editor toolbar"><div role="group">${buttonsIn(45, 'Tool')}</div></div>
      <div contenteditable="true" role="textbox" aria-label="Text"></div>`;
    await page.setContent(`<main>${editor}${editor}<button onclick="this.textContent = 'Saved'">Save</button></main>`);
    const snapshot = await captureSnapshot(page);
    const list = listOf(snapshot);
    assert.match(list, /button "Save"/);
    assert.doesNotMatch(list, /Tool \d/);
    assert.doesNotMatch(list, /more interactive elements/);
    assert.equal(snapshot.match(/button "Tool 44\."/g)?.length, 2, 'the accessibility tree still names them all');

    const bars = [...list.matchAll(/^- toolbar "Editor toolbar" \| locator: (.+?) \| 46 elements in it/gm)];
    assert.equal(bars.length, 2, list);
    for (const [position, bar] of bars.entries()) {
      const tool = page.locator(`${bar[1]} >> role=button[name="Tool 44."]`);
      assert.equal(await tool.count(), 1);
      assert.ok(
        await tool.evaluate(
          (found, index) => document.querySelectorAll('[role=toolbar]')[index]!.contains(found),
          position,
        ),
      );
    }
  } finally {
    await browser.close();
  }
});

test('a toolbar keeps in the list what only the list tells, and a short one all of it', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<main>
      <div role="toolbar" aria-label="Short">${buttonsIn(10, 'Short')}</div>
      <div role="menubar" aria-label="Long">${buttonsIn(11, 'Long')}
        <button id="icon"><svg width="9" height="9"></svg></button>
        <a href="/help">Help</a>
        <input placeholder="Find">
        <select aria-label="Size"><option>Small</option></select>
        <button style="width: 40px; overflow: hidden; white-space: nowrap">Much too long for it</button>
        <button>Color</button><button aria-expanded="false">Color</button>
        <span aria-hidden="true"><button>Unseen</button></span>
      </div></main>`);
    const list = listOf(await captureSnapshot(page));
    assert.equal(list.match(/button "Short \d\."/g)?.length, 10);
    assert.doesNotMatch(list, /button "Long \d/);
    assert.match(list, /menubar "Long".* \| 11 elements in it are not listed here/);
    for (const kept of [
      '[id="icon"]',
      'href: /help',
      'placeholder: "Find"',
      'options: Small',
      'content-overflows',
      '"Unseen"',
    ])
      assert.ok(list.includes(kept), `${kept} is missing in:\n${list}`);
    assert.equal(list.match(/button "Color" \| locator: text="Color" >> nth=[01]/g)?.length, 2, 'one name for two');
  } finally {
    await browser.close();
  }
});

test('toolbars side by side in one element are one bar', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const part = (name: string) => `<div role="toolbar">${buttonsIn(4, name)}</div>`;
    await page.setContent(`<main>
      <div role="group" aria-label="Editor">${part('Font')}${part('Align')}${part('Insert')}</div>
      <div role="group" aria-label="Filters">${part('Sort')}${part('Show')}${part('Export')}<button>Search</button></div>
    </main>`);
    const list = listOf(await captureSnapshot(page));
    assert.match(list, /group "Editor".* \| 15 elements in it are not listed here/);
    assert.doesNotMatch(list, /button "(Font|Align|Insert) /);
    assert.equal(list.match(/button "(Sort|Show|Export) \d/g)?.length, 12, 'the element holds more than toolbars');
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
