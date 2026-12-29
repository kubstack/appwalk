import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { toLocatorExpression } from '../../../src/codegen/locator.js';
import { resolveLocator } from '../../../src/browser/locator.js';

// A locator the agent used has to find the same elements in the generated test. The generated expression is run
// here against a real page, next to the locator as the agent's own tools resolve it.
const PAGE = `
  <main>
    <label for="note">Order note</label><input id="note">
    <input placeholder="Search products" aria-label="query">
    <input placeholder="Gift message (optional)" aria-label="gift">
    <img alt="Company logo" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10">
    <button title="Close dialog" aria-label="close">x</button>
    <button title="Open the &quot;quoted&quot; menu" aria-label="menu">y</button>
    <p>This list is empty. <button>Create a label</button></p>
  </main>`;

const LOCATORS = [
  'label="Order note"',
  'label=Order note',
  "label='Order note'",
  'label=/order n.te/i',
  'placeholder="Search products"',
  'placeholder=/gift message/i',
  'placeholder=Gift message (optional)',
  'alt="Company logo"',
  'title="Close dialog"',
  'title=/quoted/',
  'role=button[name="close"]',
  'text="Order note"',
  'text="This list is empty."',
  '#note',
  'frame=iframe#missing >> label="x"',
];

async function evaluateGenerated(page: Page, locator: string): Promise<number> {
  const expression = toLocatorExpression(locator);
  return await new Function('page', `return ${expression}.count();`)(page);
}

test('a label, placeholder, alt or title locator finds the same elements in the generated test as it did for the agent', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    for (const locator of LOCATORS) {
      if (locator.startsWith('frame=')) continue;
      const atRuntime = await resolveLocator(page, locator).count();
      const generated = await evaluateGenerated(page, locator);
      assert.equal(generated, atRuntime, `${locator} → ${toLocatorExpression(locator)}`);
      assert.ok(atRuntime >= 1, `${locator} should find something on the page`);
    }
  } finally {
    await browser.close();
  }
});

test('the generated expression for each kind names the locator method, not a raw selector', () => {
  assert.equal(toLocatorExpression('label="Note"'), "page.getByLabel('Note')");
  assert.equal(toLocatorExpression('placeholder=Search'), "page.getByPlaceholder('Search')");
  assert.equal(toLocatorExpression('alt="Logo"'), "page.getByAltText('Logo')");
  assert.equal(toLocatorExpression('title="It\'s"'), "page.getByTitle('It\\'s')");
  assert.equal(toLocatorExpression('label=/note/i'), 'page.getByLabel(new RegExp("note", "i"))');
  assert.equal(
    toLocatorExpression('frame=iframe#pay >> placeholder="Card number"'),
    "page.frameLocator('iframe#pay').getByPlaceholder('Card number')",
  );
});
