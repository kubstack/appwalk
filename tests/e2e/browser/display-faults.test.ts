import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { DISPLAY_FAULTS, displayFaultsOf, shownDisplayFaults } from '../../../src/browser/display-faults.js';

let browser: Browser;
let page: Page;

before(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
});
after(() => browser.close());

type Fault = (typeof DISPLAY_FAULTS)[number];

async function faultsOf(html: string): Promise<Fault[]> {
  await page.setContent(html);
  const text = await displayFaultsOf(page.locator('#it'));
  return DISPLAY_FAULTS.filter((fault) => text.includes(fault));
}

const TWO_BUTTONS = (style: string) =>
  `<style>button { all: unset; ${style} }</style><button id="it">x</button><button>y</button>`;

// A measured fault confirms a problem, so what is fine or cannot be measured must never have one.
const ELEMENTS: Array<{ what: string; html: string; faults: Fault[] }> = [
  { what: 'an ordinary text', html: '<p id="it">Order</p>', faults: [] },
  {
    what: 'nearly black on black',
    html: '<body style="background: #000"><p id="it" style="color: #111">Axe</p>',
    faults: ['low-contrast'],
  },
  {
    what: 'a color in a new notation',
    html: '<p id="it" style="color: oklch(0.95 0 0)">Axe</p>',
    faults: ['low-contrast'],
  },
  {
    what: 'a text made faint by the opacity of its parent',
    html: '<div style="opacity: 0.3"><p id="it">Axe</p></div>',
    faults: ['low-contrast'],
  },
  { what: 'a large gray heading', html: '<h1 id="it" style="font-size: 32px; color: #888">Axe</h1>', faults: [] },
  {
    what: 'white text on a picture that lets the pointer through',
    html: `<div style="position: relative"><div style="position: absolute; inset: 0; pointer-events: none; background: linear-gradient(#000, #333)"></div>
      <p id="it" style="position: relative; color: #fff">Axe</p></div>`,
    faults: [],
  },
  {
    what: 'white text on a dark layer drawn by a pseudo-element',
    html: `<style>div { position: relative; z-index: 0 } div::before { content: ''; position: absolute; inset: 0; background: #000; z-index: -1 }</style>
      <div><p id="it" style="color: #fff">Axe</p></div>`,
    faults: [],
  },
  { what: 'a disabled button', html: '<button id="it" disabled style="color: #ccc">Save</button>', faults: [] },
  {
    what: 'a tab label cut in the middle',
    html: '<div id="it" style="width: 40px; overflow: hidden; white-space: nowrap">Background</div>',
    faults: ['cut-off'],
  },
  {
    what: 'a line cut through its height',
    html: '<div id="it" style="height: 12px; overflow: hidden; font-size: 20px; line-height: 20px">Background</div>',
    faults: ['cut-off'],
  },
  {
    what: 'a name that ends with an ellipsis',
    html: '<div id="it" style="width: 40px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">Background</div>',
    faults: [],
  },
  {
    what: 'a wide text in a box that scrolls',
    html: '<div id="it" style="width: 40px; overflow: auto; white-space: nowrap">Background</div>',
    faults: [],
  },
  {
    what: 'a text only for screen readers',
    html: '<span id="it" style="position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap">Background</span>',
    faults: ['out-of-view'],
  },
  {
    what: 'a text under a button',
    html: `<div style="position: relative; width: 60px"><span id="it">Bulk</span>
      <button style="position: absolute; left: 0; top: 0; width: 60px; height: 30px">Like</button></div>`,
    faults: ['covered'],
  },
  {
    what: 'a text under the transparent link that covers its card',
    html: `<div style="position: relative; width: 60px"><span id="it">Bulk</span>
      <a href="#" style="position: absolute; inset: 0"></a></div>`,
    faults: [],
  },
  {
    what: 'a text under a header that stays in view',
    html: '<header style="position: fixed; inset: 0 0 auto; height: 60px; background: #fff"></header><p id="it">Bulk</p>',
    faults: [],
  },
  { what: 'two tiny buttons side by side', html: TWO_BUTTONS('width: 14px; height: 14px'), faults: ['too-small'] },
  {
    what: 'two small buttons with room around them',
    html: TWO_BUTTONS('display: inline-block; width: 14px; height: 14px; margin: 10px'),
    faults: [],
  },
  { what: 'a link within a sentence', html: '<p>Read <a href="#" id="it">it</a> <a href="#">all</a></p>', faults: [] },
  {
    what: 'a checkbox the browser draws',
    html: '<input type="checkbox" id="it"><input type="checkbox">',
    faults: [],
  },
  {
    what: 'a picture that did not load',
    html: '<img id="it" src="data:image/png;base64,AAAA" alt="Mug" width="50" height="50">',
    faults: ['broken-image'],
  },
];

test('an element has exactly the display faults a person would see', async () => {
  for (const { what, html, faults } of ELEMENTS) assert.deepEqual(await faultsOf(html), faults, what);
});

test('an element below the screen is measured where it is', async () => {
  const faults = await faultsOf('<div style="height: 3000px"></div><p id="it" style="color: #eee">Axe</p>');
  assert.deepEqual(faults, ['low-contrast', 'out-of-view']);
});

const LINES = '<p>A line</p>'.repeat(30);
const PLACES: Array<{ what: string; html: string; faults: Fault[] }> = [
  {
    what: 'the newest answer, scrolled out of a chat',
    html: `<div style="height: 200px; overflow: auto">${LINES}<p id="it">Answer</p></div>`,
    faults: ['out-of-view'],
  },
  {
    what: 'a pale answer, scrolled out of a chat',
    html: `<div style="height: 200px; overflow: auto">${LINES}<p id="it" style="color: #eee">Answer</p></div>`,
    faults: ['low-contrast', 'out-of-view'],
  },
  {
    what: 'a button at the end of a table that scrolls sideways',
    html: `<div style="width: 200px; overflow: auto"><table style="width: 700px"><tr><td>Name<td align="right">
      <button id="it">Open</button></table></div>`,
    faults: ['out-of-view'],
  },
  {
    what: 'a button beyond the edge of a box that does not scroll',
    html: `<div style="width: 200px; overflow: hidden"><div style="width: 700px; text-align: right">
      <button id="it">Open</button></div></div>`,
    faults: ['cut-off', 'out-of-view'],
  },
  {
    what: 'a name that has no width left',
    html: `<div style="display: grid; grid-template-columns: minmax(0, 1fr) 100%">
      <span id="it" style="overflow: hidden; white-space: nowrap; text-overflow: ellipsis">Budget</span><b>Due</b></div>`,
    faults: ['cut-off', 'out-of-view'],
  },
  {
    what: 'a link without a box of its own around a visible text',
    html: '<a id="it" href="#" style="display: contents"><b>Orders</b></a>',
    faults: [],
  },
  {
    what: 'a button with an icon and a name for screen readers',
    html: `<button id="it" style="width: 40px; height: 40px">×<span style="position: absolute; width: 1px; height: 1px;
      overflow: hidden">Close</span></button>`,
    faults: [],
  },
  {
    what: 'an article longer than the screen that starts on it',
    html: `<article id="it">${LINES.repeat(5)}</article>`,
    faults: [],
  },
  {
    what: 'a text on a page that scrolls in its body',
    html: `<style>html { height: 100%; overflow: hidden } body { height: 100%; margin: 0; overflow: auto }</style>
      ${LINES.repeat(3)}<p id="it">Last</p>`,
    faults: ['out-of-view'],
  },
];

test('what has to be scrolled to is told from what cannot be seen at all', async () => {
  for (const { what, html, faults } of PLACES) assert.deepEqual(await faultsOf(html), faults, what);
});

test('a button that only shows under the mouse is not seen, but nothing cuts it either', async () => {
  await page.setContent('<button id="it" style="opacity: 0">Done</button>');
  assert.equal(await displayFaultsOf(page.locator('#it')), 'out-of-view (it is not shown)');
});

test('measuring leaves every box where it was', async () => {
  const html = `<div id="box" style="height: 200px; overflow: auto">${LINES}<p id="it">Answer</p></div>`;
  await faultsOf(`<div style="height: 3000px"></div>${html}`);
  assert.deepEqual(await page.evaluate(() => [scrollY, document.querySelector('#box')!.scrollTop]), [0, 0]);
});

test('what waits out of sight is not listed among the faults on the screen', async () => {
  await page.setContent(PLACES.map(({ html }) => html.replace('id="it"', '')).join(''));
  assert.deepEqual(await shownDisplayFaults(page), []);
});

test('measuring leaves no style behind', async () => {
  await faultsOf('<p id="it">Axe</p>');
  assert.equal(await page.evaluate(() => document.adoptedStyleSheets.length), 0);
});

test('the faults on the screen are listed once for each control, by its name', async () => {
  await page.setContent(`<button style="color: #eee; background: #fff"><b>Save</b> <i>now</i></button><p>Fine</p>
    <div style="height: 3000px"></div><p style="color: #eee">Below</p>`);
  const listed = await shownDisplayFaults(page);
  assert.equal(listed.length, 1, listed.join('\n'));
  assert.match(listed[0]!, /^<button> "Save now": low-contrast \(1\.\d:1, needs 4\.5:1\)$/);
});
