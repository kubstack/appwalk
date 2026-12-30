import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { captureScreenshot } from '../../../src/browser/screenshot.js';
import { Redactor } from '../../../src/security/redaction.js';

const redactor = new Redactor(['jane@example.test']);
let browser: Browser;
let page: Page;

before(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
});
after(() => browser.close());

const STYLE = '<style>body { margin: 0 } input, textarea { all: unset; background: #fff }</style>';
const at = (top: number) => `style="position: absolute; left: 0; top: ${top}px; width: 100px; height: 20px"`;

/** Whether the picture is black at each of the heights, in the middle of a control placed by `at`. */
async function coveredAt(picture: string, tops: number[], left = 50): Promise<boolean[]> {
  const viewer = await browser.newPage();
  try {
    return await viewer.evaluate(
      async ({ picture, tops, left }) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${picture}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        return tops.map((top) =>
          context
            .getImageData(left, top + 10, 1, 1)
            .data.slice(0, 3)
            .every((part) => part < 40),
        );
      },
      { picture, tops, left },
    );
  } finally {
    await viewer.close();
  }
}

test('typed text is covered in a screenshot, and what is chosen or pressed is not', async () => {
  const typed = ['text', 'password', 'email', 'tel', 'number', 'date', 'file', 'made-up'];
  const chosen = ['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'image', 'CheckBox'];
  const controls = [
    ...[...typed, ...chosen].map((type) => ({
      what: type,
      open: `input value="#ffffff" type="${type}"`,
      covered: typed.includes(type),
    })),
    { what: 'no type', open: 'input', covered: true },
    { what: 'textarea', open: 'textarea', covered: true },
  ].map((control, index) => ({ ...control, top: index * 25 }));
  await page.setContent(
    STYLE + controls.map(({ open, top }) => `<${open} ${at(top)}>${open === 'textarea' ? '</textarea>' : ''}`).join(''),
  );
  const covered = await coveredAt(
    await captureScreenshot(page, redactor),
    controls.map(({ top }) => top),
  );
  assert.deepEqual(
    controls.map(({ what }, index) => [what, covered[index]]),
    controls.map(({ what, covered }) => [what, covered]),
  );
});

const inFrame = (html: string) =>
  `<iframe style="border: 0; width: 300px; height: 300px" srcdoc='${STYLE}${html}'></iframe>`;

test('typed text is covered in a frame too', async () => {
  await page.setContent(STYLE + inFrame(`<input ${at(0)}><input type="checkbox" ${at(50)}>`));
  await page.frameLocator('iframe').locator('input').first().waitFor();
  assert.deepEqual(await coveredAt(await captureScreenshot(page, redactor), [0, 50]), [true, false]);
});

test('a frame that goes away during a screenshot costs neither the picture nor the cover', async () => {
  await page.setContent(`${STYLE}<div>${inFrame(`<input ${at(0)}>`)}</div><input type="checkbox" ${at(350)}>`);
  await page.frameLocator('iframe').locator('input').waitFor();
  // The frames are listed first and then replaced, which is what a page does that changes its advertisement.
  const listed = page.frames();
  await page.locator('div').evaluate((holder) => void holder.replaceChildren(holder.firstElementChild!.cloneNode()));
  await page.frameLocator('iframe').locator('input').waitFor();
  const replaced = new Proxy(page, {
    get(target, name) {
      if (name === 'frames') return () => listed;
      const value: unknown = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  assert.deepEqual(await coveredAt(await captureScreenshot(replaced, redactor), [0, 350]), [true, false]);
});

test('typed text is covered in a page that forbids added styles, and in a shadow root', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.route('**/strict', (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "style-src 'self'" },
      body: '<input value="typed"><p></p>',
    }),
  );
  await page.goto('http://strict.test/strict');
  await page.evaluate(() => {
    const [field, holder] = [document.querySelector('input')!, document.querySelector('p')!];
    const inside = field.cloneNode() as HTMLElement;
    holder.attachShadow({ mode: 'open' }).append(inside);
    for (const [element, top] of [
      [field, 0],
      [inside, 0],
      [holder, 100],
    ] as const)
      Object.assign(element.style, { position: 'absolute', left: '0', top: `${top}px`, width: '100px', margin: '0' });
  });
  assert.deepEqual(await coveredAt(await captureScreenshot(page, redactor), [0, 100, 200]), [true, true, false]);
  const left = await page.evaluate(() => document.adoptedStyleSheets.length);
  assert.equal(left, 0, 'the page is left as it was');
  await page.close();
});

test('a window above a field stays readable, and a secret the page shows is covered', async () => {
  const wide = (text: string) => `<span style="font: 20px/20px monospace; white-space: nowrap">${text}</span>`;
  await page.setContent(
    `${STYLE}<input ${at(0)}><div ${at(0)}><p style="margin: 0; height: 20px; background: #fff"></p></div>
    <div ${at(50)}>${wide('jane@example.test')}</div>
    <div ${at(100)}>${wide('jane@<b>example</b>.test')}</div>
    <div ${at(150)}>${wide('&nbsp;'.repeat(17))}</div>`,
  );
  const picture = await captureScreenshot(page, redactor);
  assert.deepEqual(await coveredAt(picture, [0, 50, 100, 150]), [false, true, true, false]);
  assert.deepEqual(await coveredAt(picture, [0, 50, 100, 150], 190), [false, true, true, false], 'to its end');
});
