import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Locator, type Page } from 'playwright';
import { resolveLocator } from '../../../src/browser/locator.js';
import { toLocatorExpression } from '../../../src/codegen/locator.js';

// A generated test writes each locator the agent used as Playwright code. That code has to find exactly the
// elements the run found, or a step that worked in the run fails in the test, or acts on another element.

const PAGE = `
  <nav><a href="/">Shop</a><a href="/">shop</a><a href="/">  Shop  </a><a href="/">Back to the shop</a></nav>
  <p>Order confirmed</p><p>order confirmed</p><p>Order confirmed today</p><p>Order  #1003</p>
  <label>Email <input id="email"></label><label>Email again <input id="email2"></label>
  <input placeholder="Search products"><input placeholder="Search">
  <img alt="Logo" src="data:,"><img alt="Logo small" src="data:,">
  <span title="Help">?</span><span title="Help centre">??</span>
  <button>Save</button><button>Save draft</button>`;

const LOCATORS = [
  'role=link[name="Shop"]',
  'role=link[name="shop"]',
  'role=link[name="Shop"] >> nth=1',
  'role=button[name="Save"]',
  'text="Order confirmed"',
  'text=/order confirmed/i',
  'label=Email',
  'label="Email"',
  'placeholder=Search',
  'placeholder="Search"',
  'alt=Logo',
  'title=Help',
  'nav >> a',
  'p:nth-of-type(2)',
];

async function elementsOf(locator: Locator): Promise<string[]> {
  return locator.evaluateAll((elements) => elements.map((element) => element.outerHTML));
}

function generatedLocator(page: Page, locator: string): Locator {
  return new Function('page', `return ${toLocatorExpression(locator)};`)(page) as Locator;
}

test('every locator form finds the same elements in the run and in the generated test', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    for (const locator of LOCATORS) {
      assert.deepEqual(
        await elementsOf(generatedLocator(page, locator)),
        await elementsOf(resolveLocator(page, locator)),
        `${locator} → ${toLocatorExpression(locator)}`,
      );
    }
  } finally {
    await browser.close();
  }
});
