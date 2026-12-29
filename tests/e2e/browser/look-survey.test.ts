import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { LookSurvey } from '../../../src/agent/look-survey.js';
import { readPageLook } from '../../../src/browser/page-look.js';
import { defaultRedactor } from '../../../src/security/redaction.js';

let browser: Browser;
let page: Page;

before(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.route('https://shop.example/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: PAGES[new URL(route.request().url()).pathname]! }),
  );
});
after(() => browser.close());

const button = (height: number, name: string) => `<button style="height: ${height}px">${name}</button>`;
const row = (gaps: number[]) =>
  `<div style="display: flex">${gaps.map((gap) => `<b style="margin-left: ${gap}px">Tab</b>`).join('')}</div>`;

const PAGES: Record<string, string> = {
  '/cart': `<main style="font-family: Arial"><p>Goods</p>${button(40, 'Checkout')}</main>`,
  '/order': `<main style="font-family: Georgia"><p>Thanks</p>${button(28, 'Pay')}</main>`,
  '/even': row([0, 10, 10, 10]),
  '/uneven': row([0, 10, 24, 10]),
  '/centered': '<div style="text-align: center"><p>One</p><p>Two words</p><p>Three</p></div>',
  '/jumps': `<div id="ad"></div><p style="height: 300px">Read this</p>
    <script>setTimeout(() => { document.getElementById('ad').style.height = '300px'; }, 200)</script>`,
};

const open = (path: string) => page.goto(`https://shop.example${path}`);

test('the styles of all pages of one screen width are compared', async () => {
  const survey = new LookSurvey(defaultRedactor);
  await open('/cart');
  const [first] = await survey.notesOn(page);
  assert.match(first!, /- 40 px high.*"Checkout" on \/cart/);
  assert.deepEqual(await survey.notesOn(page), [], 'what the model knows already is not repeated');

  await open('/order');
  const [both] = await survey.notesOn(page);
  assert.match(both!, /2 page\(s\)[^]*Arial[^]*Georgia[^]*40 px high.*\/cart[^]*28 px high.*"Pay" on \/order/);

  survey.forgetTold();
  assert.deepEqual(await survey.notesOn(page), [both], 'a new conversation is told everything again');

  await page.setViewportSize({ width: 390, height: 800 });
  const [phone] = await survey.notesOn(page);
  assert.match(phone!, /1 page\(s\)/);
  assert.doesNotMatch(phone!, /Checkout/);
  await page.setViewportSize({ width: 800, height: 600 });
});

test('a row of like elements is uneven only when its gaps or edges differ', async () => {
  await open('/even');
  assert.deepEqual((await readPageLook(page)).uneven, []);
  await open('/centered');
  assert.deepEqual((await readPageLook(page)).uneven, []);
  await open('/uneven');
  assert.deepEqual((await readPageLook(page)).uneven, [
    '4 <b> elements (Tab | Tab | Tab): gaps between them are 10, 24, 10 px',
  ]);
});

test('what moves by itself while a page is loading is named', async () => {
  await open('/even');
  assert.deepEqual((await readPageLook(page)).jumps, []);
  await open('/jumps');
  await page.waitForTimeout(500);
  assert.deepEqual((await readPageLook(page)).jumps, ['Read this']);
});
