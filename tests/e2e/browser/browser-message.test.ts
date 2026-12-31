import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { burst, click, fill, pressKey } from '../../../src/browser/actions.js';
import { captureSnapshot } from '../../../src/browser/snapshot.js';
import { pageContent } from '../../../src/agent/page-content.js';
import { verifyFlow } from '../../../src/agent/verification.js';
import { verifyExpectation } from '../../../src/agent/tools.js';
import { shortenPage } from '../../../src/chat/page-update.js';
import { BrowserTracker, createBrowserLifecycle } from '../../../src/execution/browser-lifecycle.js';

const FORM = `<form action="/sent">
  <label>Your name <input id="name" required></label>
  <label>Email <input id="email" type="email" required></label>
  <button>Send</button>
</form>`;
const REFUSED = /^Browser message: (.*)$/m;
const noTraffic = { network: [], runtimeErrors: [] };

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser.close());

async function open(body: string): Promise<Page> {
  const lifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium' });
  const context = await lifecycle.createContext(browser);
  await context.route('https://app.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: route.request().url().includes('/sent') ? '<h1>Thank you</h1>' : body,
    }),
  );
  const page = await lifecycle.createPage(context);
  await page.goto('https://app.test/');
  return page;
}

test('a form the browser refuses says so, however it was sent and as often as it is', async () => {
  const page = await open(FORM);
  const atStart = await captureSnapshot(page);
  assert.doesNotMatch(atStart, REFUSED);

  const refused = await click(page, 'text="Send"');
  assert.match(refused.snapshot, /^Browser message: ".+" at the field "Your name"\. The form was not sent\.$/m);
  assert.equal(await page.locator(':focus:invalid').count(), 1, 'what a generated test checks');
  const again = await burst(page, 'click', 'text="Send"', 2);
  assert.match(shortenPage(pageContent(again.snapshot), refused.snapshot), REFUSED);

  const checked = await verifyExpectation(page, { expectationIndex: 1, assertion: 'visible', locator: '#name' });
  assert.match(checked.snapshot, REFUSED, 'a look at the page does not end it');

  assert.doesNotMatch((await fill(page, '#name', 'Anna')).snapshot, REFUSED);
  await fill(page, '#email', 'foo@');
  assert.match(
    (await pressKey(page, '#email', 'Enter')).snapshot,
    /^Browser message: ".*foo@.*" at the field "Email"/m,
  );
  await fill(page, '#email', 'anna@app.test');
  const sent = await click(page, 'text="Send"');
  assert.match(sent.snapshot, /Thank you/);
  assert.doesNotMatch(sent.snapshot, REFUSED);
});

test('a form the browser refuses is a rejection', async () => {
  const page = await open(FORM);
  const flowStartSnapshot = await captureSnapshot(page);
  const { snapshot: finalSnapshot, url } = await click(page, 'text="Send"');
  const flow = { flowStartUrl: url, flowStartSnapshot, finalUrl: url, network: [], finalPage: noTraffic };
  assert.equal(verifyFlow('rejection', { ...flow, finalSnapshot }), true);
  assert.equal(verifyFlow('rejection', { ...flow, finalSnapshot: flowStartSnapshot }), false);
  assert.equal(verifyFlow('completion', { ...flow, finalSnapshot }), false);
});

test('a form inside a web component is watched too', async () => {
  const page = await open(`<x-form></x-form><script>
    customElements.define('x-form', class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(FORM)}; }
    });
  </script>`);
  assert.match((await click(page, 'text="Send"')).snapshot, /at the field "Your name"/);
});

test('a page that only asks whether a value is valid, or shows its own message, is no refusal of the browser', async () => {
  const page = await open(`
    <input id="live" type="email" aria-label="Live" oninput="this.checkValidity()">
    <form><input aria-label="Own" required oninvalid="event.preventDefault(); this.focus()"><button>Own</button></form>
    <form novalidate onsubmit="event.preventDefault(); this.checkValidity()"><input required><button>Plain</button></form>
  `);
  assert.doesNotMatch((await fill(page, '#live', 'foo')).snapshot, REFUSED);
  assert.doesNotMatch((await pressKey(page, '#live', 'a')).snapshot, REFUSED);
  assert.doesNotMatch((await click(page, 'role=button[name="Own"]')).snapshot, REFUSED);
  assert.doesNotMatch((await click(page, 'text="Plain"')).snapshot, REFUSED);
});

test('a message the page gives to the browser is repeated in its own words', async () => {
  const page = await open(`<input id="code" placeholder="Code">
    <button type="button" onclick="code.setCustomValidity('This code has expired'); code.reportValidity()">Apply</button>`);
  assert.match(
    (await click(page, 'text="Apply"')).snapshot,
    /^Browser message: "This code has expired" at the field "Code"/m,
  );
});

test('a page that has the browser check the form while it is being sent is refused the same way', async () => {
  const page = await open(`<form novalidate onsubmit="event.preventDefault(); this.reportValidity()">
    <label>Email <input id="email" type="email" required></label><button>Send</button></form>`);
  await fill(page, '#email', 'foo@');
  assert.match((await click(page, 'text="Send"')).snapshot, /^Browser message: ".*foo@.*" at the field "Email"/m);
});
