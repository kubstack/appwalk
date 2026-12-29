import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { click, goBack, navigate, simulateLatency } from '../../../src/browser/actions.js';
import { openStartPage } from '../../../src/browser/open-page.js';
import { captureSnapshot } from '../../../src/browser/snapshot.js';

/** An application that shows a page only once its data has come, from a server under another name, which makes it
 * another site to the browser. It does so when it is opened and when the visitor goes back too, and one of its pages is
 * code that is loaded when it is needed. */
const application = (
  port: number,
) => `<main><h1>Loading</h1><button>Book</button><button>Report</button><button>Help</button></main><script>
  const show = async (name) => {
    await fetch('http://localhost:${port}/data/' + name);
    document.querySelector('h1').textContent = name;
  };
  const [book, report, help] = document.querySelectorAll('button');
  book.onclick = async () => { await show('Booking'); history.pushState(null, '', '/book'); };
  report.onclick = () => show('Report');
  help.onclick = () => document.head.append(Object.assign(document.createElement('script'), { src: '/data/help.js' }));
  onpopstate = () => show('Home');
  show('Home');
</script>`;

let browser: Browser;
const server = createServer((request, response) => {
  if (request.url === '/data/Report') return; // Never answers.
  response.setHeader('access-control-allow-origin', '*');
  if (request.url?.startsWith('/data/')) {
    const body = request.url.endsWith('.js') ? 'document.querySelector("h1").textContent = "Help"' : '';
    return void setTimeout(() => response.end(body), 1000);
  }
  response.setHeader('content-type', 'text/html');
  response.end(application(request.socket.localPort!));
});
before(async () => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

async function openApplication(): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await openStartPage(page, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  return page;
}

test('a page is read once it has what it asked for, not while it still shows what was there before', async () => {
  const page = await openApplication();
  assert.match(await captureSnapshot(page), /heading "Home"/, 'what loads late is not taken for the first action');
  const booking = await click(page, 'text="Book"');
  assert.match(booking.snapshot, /heading "Booking"/);
  assert.doesNotMatch(booking.snapshot, /Still loading/);
  assert.match((await goBack(page)).snapshot, /heading "Home"/);
  assert.match((await click(page, 'text="Help"')).snapshot, /heading "Help"/);
  assert.match((await navigate(page, page.url())).snapshot, /heading "Home"/);
});

test('an answer that does not come is said, and a simulated delay is not waited for', async () => {
  const page = await openApplication();
  const report = await click(page, 'text="Report"');
  assert.match(report.snapshot, /heading "Home"[\s\S]*Still loading: no answer yet from http:\/\/localhost:\d+,/);

  const slow = await openApplication();
  await simulateLatency(slow, '**/data/*', 2000);
  const meanwhile = await click(slow, 'text="Book"');
  assert.match(meanwhile.snapshot, /heading "Home"/, 'the persona sees the page while it waits');
});

test('an action after which the page is busy for a while went well, and its outcome is read', async () => {
  const page = await browser.newPage();
  await page.setContent(`<button>Open</button><p></p><script>
    document.querySelector('button').onclick = () => setTimeout(() => {
      for (const end = Date.now() + 7000; Date.now() < end; );
      document.querySelector('p').textContent = 'Opened';
    });
  </script>`);
  assert.match((await click(page, 'text="Open"')).snapshot, /paragraph: Opened/);
});

test('a picture opened by its address is read at once, although it has no body', async () => {
  const page = await browser.newPage();
  const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><text y="20">Plan</text></svg>';
  await page.route('**/plan.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: picture }));
  const startedAt = Date.now();
  const { snapshot } = await navigate(page, 'http://127.0.0.1/plan.svg');
  assert.match(snapshot, /Plan/);
  assert.ok(Date.now() - startedAt < 5000, 'nothing is waited for');
});
