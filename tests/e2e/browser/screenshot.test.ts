import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { captureScreenshot } from '../../../src/browser/screenshot.js';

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
async function coveredAt(picture: string, tops: number[]): Promise<boolean[]> {
  const viewer = await browser.newPage();
  try {
    return await viewer.evaluate(
      async ({ picture, tops }) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${picture}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        return tops.map((top) =>
          context
            .getImageData(50, top + 10, 1, 1)
            .data.slice(0, 3)
            .every((part) => part < 40),
        );
      },
      { picture, tops },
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
    await captureScreenshot(page),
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
  assert.deepEqual(await coveredAt(await captureScreenshot(page), [0, 50]), [true, false]);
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
  assert.deepEqual(await coveredAt(await captureScreenshot(replaced), [0, 350]), [true, false]);
});
