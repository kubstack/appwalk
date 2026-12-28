import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { click, goBack, simulateLatency } from '../../src/browser/actions.js';

/** An application that shows a page only once the server has answered, also when the visitor goes back. */
const APPLICATION = `<main><h1>Home</h1><button>Book</button><button>Report</button></main><script>
  const show = async (name) => {
    await fetch('/data/' + name);
    document.querySelector('h1').textContent = name;
  };
  const [book, report] = document.querySelectorAll('button');
  book.onclick = async () => { await show('Booking'); history.pushState(null, '', '/book'); };
  report.onclick = () => show('Report');
  onpopstate = () => show('Home');
</script>`;

let browser: Browser;
const server = createServer((request, response) => {
  if (request.url === '/data/Report') return; // Never answers.
  if (request.url?.startsWith('/data/')) return void setTimeout(() => response.end(), 1000);
  response.setHeader('content-type', 'text/html');
  response.end(APPLICATION);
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
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  return page;
}

test('a page is read once the application has answered, not while it still shows what was there before', async () => {
  const page = await openApplication();
  const booking = await click(page, 'text="Book"');
  assert.match(booking.snapshot, /heading "Booking"/);
  assert.doesNotMatch(booking.snapshot, /Still loading/);
  assert.match((await goBack(page)).snapshot, /heading "Home"/);
});

test('an answer that does not come is said, and a simulated delay is not waited for', async () => {
  const page = await openApplication();
  const report = await click(page, 'text="Report"');
  assert.match(report.snapshot, /heading "Home"[\s\S]*Still loading: the application has not answered 1 request yet/);

  const slow = await openApplication();
  await simulateLatency(slow, '**/data/*', 2000);
  const meanwhile = await click(slow, 'text="Book"');
  assert.match(meanwhile.snapshot, /heading "Home"/, 'the persona sees the page while it waits');
});
