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

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';

/** An element with a box laid over it. */
const over = (html: string, style: string, content = '') =>
  `<div style="position: relative; width: 60px">${html}<div style="position: absolute; ${style}">${content}</div></div>`;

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
    what: 'a text under a header that stays in view, at the very top of the page',
    html: '<header style="position: fixed; inset: 0 0 auto; height: 60px; background: #fff"></header><p id="it">Bulk</p>',
    faults: ['covered'],
  },
  ...Object.entries({
    'a button with an icon': `<button id="it" aria-label="Next" style="width: 60px; height: 40px">${ICON}</button>`,
    'a filled field': '<input id="it" value="Next" style="width: 60px; height: 40px">',
    'a select': '<select id="it" style="width: 60px; height: 40px"><option>Next</option></select>',
    'a checkbox': '<input type="checkbox" id="it" style="width: 60px; height: 40px">',
    'a picture': `<img id="it" src="data:image/svg+xml,${encodeURIComponent(ICON)}" width="60" height="40">`,
  }).map(([what, html]) => ({
    what: `${what} under another box`,
    html: over(html, 'left: 6px; top: 6px; width: 60px; height: 40px; background: #fff'),
    faults: ['covered'] satisfies Fault[],
  })),
  {
    what: 'a button with an icon and a badge in its corner',
    html: over(
      `<button id="it" style="width: 40px; height: 40px">${ICON}</button>`,
      'left: 26px; top: -4px; background: red',
      '12',
    ),
    faults: [],
  },
  {
    what: 'a field with an icon at its end',
    html: over('<input id="it" style="width: 60px; height: 40px">', 'left: 40px; top: 10px', ICON),
    faults: [],
  },
  {
    what: 'an empty field under its floating label',
    html: `<div style="position: relative"><input id="it" style="width: 100px; height: 20px">
      <label for="it" style="position: absolute; left: 0; top: 0; width: 100px; height: 20px; background: #fff">Name</label></div>`,
    faults: [],
  },
  {
    what: 'a checkbox under the look its label draws over it',
    html: `<label style="position: relative"><input type="checkbox" id="it">
      <span style="position: absolute; inset: 0; background: #06c"></span></label>`,
    faults: [],
  },
  {
    what: 'a select under a look that lets the pointer through',
    html: over(
      '<select id="it"><option>One</option></select>',
      'inset: 0; background: #eee; pointer-events: none',
      'One',
    ),
    faults: [],
  },
  {
    what: 'a button with an icon under an open menu',
    html: `<div style="position: relative"><button id="it" style="width: 40px; height: 40px">${ICON}</button>
      <div role="menu" style="position: absolute; inset: 0; background: #fff">Copy</div></div>`,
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

const SAVE = '<button id="it" style="display: block; width: 120px; height: 40px">Save</button>';
const TALL = '<div style="height: 1500px"></div>';
const fixedTo = (edge: string, content = 'Bar', attributes = '') =>
  `<div ${attributes} style="position: fixed; left: 0; right: 0; ${edge}: 0; height: 70px; background: #ddd">${content}</div>`;
const BARS: Array<{ what: string; html: string; covered: boolean }> = [
  { what: 'the last button under a bar at the bottom', html: TALL + SAVE + fixedTo('bottom'), covered: true },
  { what: 'the first button under a bar at the top', html: SAVE + TALL + fixedTo('top'), covered: true },
  {
    what: 'the last button of a list that scrolls by itself',
    html: `<div style="height: 100vh; overflow: auto">${TALL}${SAVE}</div>${fixedTo('bottom')}`,
    covered: true,
  },
  {
    what: 'a button of one bar under another bar',
    html: `<div style="position: fixed; bottom: 0; left: 0">${SAVE}</div>${fixedTo('bottom')}`,
    covered: true,
  },
  { what: 'a button that scrolls out from under a bar', html: SAVE + TALL + fixedTo('bottom'), covered: false },
  {
    what: 'a button with room left for the bar',
    html: `<div style="padding-bottom: 80px">${TALL}${SAVE}</div>${fixedTo('bottom')}`,
    covered: false,
  },
  {
    what: 'a button under the column of a table that stays in view',
    html: `<div id="table" style="width: 300px; overflow: auto"><div style="display: flex; width: 900px">
      <div style="position: sticky; left: 0; min-width: 140px; height: 40px; background: #fff">Name</div>
      ${SAVE}</div></div><script>table.scrollLeft = 130</script>`,
    covered: false,
  },
  {
    what: 'a bar that lets the pointer through',
    html: TALL + SAVE + fixedTo('bottom').replace('style="', 'style="pointer-events: none; '),
    covered: false,
  },
  { what: 'an open menu', html: TALL + SAVE + fixedTo('bottom', 'Menu', 'role="menu"'), covered: false },
  {
    what: 'a bar that a script hides on the way down',
    html: `${TALL}${SAVE}${fixedTo('bottom', 'Bar', 'id="bar"')}<script>
      addEventListener('scroll', () => { bar.style.display = scrollY > 300 ? 'none' : 'block' })</script>`,
    covered: false,
  },
  {
    what: 'an article longer than the screen under a header',
    html: `${fixedTo('top')}<article id="it">${LINES.repeat(5)}</article>`,
    covered: false,
  },
];

test('a bar covers what no scrolling brings out from under it', async () => {
  for (const { what, html, covered } of BARS) {
    const faults = await faultsOf(`<style>body { margin: 0 }</style>${html}`);
    assert.equal(faults.includes('covered'), covered, what);
    assert.equal(await page.evaluate(() => scrollY), 0, `${what}: the page is back where it was`);
  }
});

test('the cover names the bar, and a look at the whole screen leaves it out', async () => {
  await page.setContent(SAVE + TALL + fixedTo('top', 'Free delivery'));
  assert.equal(
    await displayFaultsOf(page.locator('#it')),
    'covered (by <div> "Free delivery", wherever the page is scrolled)',
  );
  assert.deepEqual(await shownDisplayFaults(page), []);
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

test('a covered button with an icon is listed once, a picture under its caption is not', async () => {
  const cover = 'inset: 0; background: #fff';
  const picture = `<img src="data:image/svg+xml,${encodeURIComponent(ICON)}" width="60" height="40">`;
  await page.setContent(
    over(`<button aria-label="Next" style="width: 60px; height: 40px">${picture}</button>`, cover) +
      over(picture, cover),
  );
  assert.deepEqual(await shownDisplayFaults(page), ['<button> "Next": covered (by <div>)']);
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
