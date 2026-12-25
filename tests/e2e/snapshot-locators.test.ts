import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { captureSnapshot } from '../../src/browser/snapshot.js';

// The snapshot hands the agent a locator for each control, and the agent uses it as it is. A locator that matches
// nothing costs a step and a timeout, so each one is run here.
test('every locator the snapshot offers finds exactly its own control', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <main>
        <button aria-label="Close dialog">×</button>
        <button>Save</button>
        <input type="button" value="Apply coupon">
        <input type="reset" value="Clear form">
        <input type="submit" value="Place order">
        <input type="image" alt="Search site" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20">
        <span role="button" aria-label="Open menu" tabindex="0">≡</span>
        <input type="text" aria-label="Postal code">
      </main>
    `);
    const snapshot = await captureSnapshot(page);
    const interactive = snapshot.slice(snapshot.indexOf('Interactive elements:'));
    const wanted: Array<[RegExp, string]> = [
      [/button "Close dialog"/, 'aria-label button'],
      [/button "Save"/, 'plain button'],
      [/button "Apply coupon"/, 'input type=button'],
      [/button "Clear form"/, 'input type=reset'],
      [/button "Place order"/, 'input type=submit'],
      [/button "Search site"/, 'input type=image'],
      [/button "Open menu"/, 'role=button with aria-label'],
      [/textbox "Postal code"/, 'input with aria-label'],
    ];
    for (const [identity, what] of wanted) {
      const line = interactive.split('\n').find((candidate) => identity.test(candidate));
      assert.ok(line, `${what}: not in the snapshot`);
      const locator = /\| locator: (.+?)(?: \||$)/.exec(line!)?.[1];
      assert.ok(locator, `${what}: no locator in ${line}`);
      assert.equal(await page.locator(locator!).count(), 1, `${what}: ${locator} should match one element`);
    }
  } finally {
    await browser.close();
  }
});
