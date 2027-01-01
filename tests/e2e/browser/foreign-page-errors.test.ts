import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { EvidenceRecorder } from '../../../src/evidence/recorder.js';
import { createOriginPolicy, isForeignSite } from '../../../src/safety/origin-policy.js';

const APPLICATION = 'https://shop.example/';
const FAILING_PAGE = `<h1>Failing</h1>
  <script src="https://cdn.test/dead.js"></script><script src="/broken.js"></script>
  <script>console.error('logged'); setTimeout(() => { throw new Error('uncaught'); }, 0);</script>`;
const PAGES: Record<string, string> = {
  [APPLICATION]: `<h1>Shop</h1>
    <a id="new-tab" href="https://elsewhere.test/" target="_blank">New tab</a>
    <a id="same-tab" href="https://elsewhere.test/">Same tab</a>
    <a id="own-page" href="https://docs.shop.example/">Own page</a>
    <a id="dead-link" href="https://gone.test/" target="_blank">Dead link</a>
    <button id="api" onclick="fetch('https://api.test/prices').catch(() => {})">Prices</button>
    <button id="embed" onclick="document.body.append(Object.assign(document.createElement('iframe'), { src: 'https://elsewhere.test/' }))">Embed</button>`,
  'https://elsewhere.test/': `${FAILING_PAGE}<a id="back" href="https://shop.example/paid">Back to the shop</a>`,
  'https://docs.shop.example/': FAILING_PAGE,
};

let browser: Browser;
before(async () => void (browser = await chromium.launch({ headless: true })));
after(() => browser.close());

async function openShop(): Promise<{ context: BrowserContext; page: Page; recorder: EvidenceRecorder }> {
  const context = await browser.newContext();
  await context.route('**/*', (route) => {
    const url = route.request().url();
    const body = PAGES[url];
    if (body !== undefined) return route.fulfill({ contentType: 'text/html', body });
    // What the two sites themselves do not have fails with a status, any other host does not answer at all.
    return /^https:\/\/(?:\w+\.)?(?:shop\.example|elsewhere\.test)\//.test(url)
      ? route.fulfill({ status: 500, body: 'failed' })
      : route.abort('namenotresolved');
  });
  const page = await context.newPage();
  await page.goto(APPLICATION);
  const policy = createOriginPolicy(APPLICATION);
  const recorder = new EvidenceRecorder(context, undefined, { isForeignSite: (url) => isForeignSite(policy, url) });
  return { context, page, recorder };
}

/** The errors once `count` of them have come, each with its address or message, and whether it is marked as foreign. */
async function errorsOf(recorder: EvidenceRecorder, count: number): Promise<Array<[string, boolean]>> {
  const deadline = Date.now() + 5_000;
  const own = () => recorder.runtimeErrors.filter(({ url, lifecycle }) => !lifecycle && !url?.endsWith('/favicon.ico'));
  while (own().length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  return own()
    .map(({ url, message, foreignPage }): [string, boolean] => [url ?? message, foreignPage === true])
    .sort(([left], [right]) => left.localeCompare(right));
}

const failuresOf = (origin: string, foreign: boolean): Array<[string, boolean]> => [
  ['https://cdn.test/dead.js', foreign],
  [`${origin}/broken.js`, foreign],
  ['logged', foreign],
  ['uncaught', foreign],
];

for (const link of ['new-tab', 'same-tab'])
  test(`the errors of another site's page opened by a link are marked (${link})`, async () => {
    const { context, page, recorder } = await openShop();
    await page.click(`#${link}`);
    assert.deepEqual(await errorsOf(recorder, 4), failuresOf('https://elsewhere.test', true));
    // The application sent the visitor there, so that request is its own; what the page then loaded is not.
    const marked = recorder.network
      .filter(({ url }) => !url.endsWith('/favicon.ico'))
      .map(({ url, foreignPage }) => [url, foreignPage === true]);
    assert.deepEqual(marked, [
      ['https://elsewhere.test/', false],
      ['https://elsewhere.test/broken.js', true],
    ]);
    await context.close();
  });

test('the errors of a page under another subdomain of the application are its own', async () => {
  const { context, page, recorder } = await openShop();
  await page.click('#own-page');
  assert.deepEqual(await errorsOf(recorder, 4), failuresOf('https://docs.shop.example', false));
  await context.close();
});

test('a failed request of the application to another site is its own, and so is a link that leads nowhere', async () => {
  const { context, page, recorder } = await openShop();
  await page.click('#api');
  await page.click('#dead-link');
  assert.deepEqual(await errorsOf(recorder, 2), [
    ['https://api.test/prices', false],
    ['https://gone.test/', false],
  ]);
  await context.close();
});

test('the errors of another site embedded in a page of the application are its own', async () => {
  const { context, page, recorder } = await openShop();
  await page.click('#embed');
  assert.deepEqual(await errorsOf(recorder, 4), failuresOf('https://elsewhere.test', false));
  await context.close();
});

test('the application that fails on the way back from another site fails itself', async () => {
  const { context, page, recorder } = await openShop();
  await page.click('#same-tab');
  await errorsOf(recorder, 4);
  await page.click('#back');
  const errors = await errorsOf(recorder, 5);
  assert.deepEqual(
    errors.filter(([, foreign]) => !foreign),
    [['https://shop.example/paid', false]],
  );
  await context.close();
});
