import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { opensPage, STEP_NAMES } from '../../../src/agent/steps.js';
import { executeToolCall } from '../../../src/agent/tools.js';
import type { BrowserLifecycle } from '../../../src/browser/actions.js';
import { openStartPage } from '../../../src/browser/open-page.js';
import type { EvidenceEntry } from '../../../src/evidence/log.js';
import { writeGeneratedSuite } from '../../../src/execution/generated-suite.js';

// The run and the generated test each have code of their own for the same steps, as a test works without Appwalk. Here
// both go through the same pages, so the two cannot drift apart unnoticed.

type Step = [name: string, input?: Record<string, unknown>];

const click: Step = ['click', { locator: '#go' }];

async function serve<T>(handler: RequestListener, use: (url: string) => Promise<T>): Promise<T> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const lifecycle: BrowserLifecycle = {
  launchBrowser: () => chromium.launch(),
  createContext: (browser, storageState) => browser.newContext({ storageState }),
  createPage: (context) => context.newPage(),
  prepareContext: async () => undefined,
  preparePage: async () => undefined,
};

/** Takes the steps as a run does, and returns what the page shows then. */
async function shownInRun(url: string, steps: readonly Step[]): Promise<string | null> {
  const browser = await chromium.launch();
  let page: Page = await (await browser.newContext()).newPage();
  try {
    await openStartPage(page, url);
    const tabs = new Map([['tab-0', page]]);
    for (const [name, input = {}] of steps) {
      const result = await executeToolCall(page, { id: name, name, input }, tabs, { browserLifecycle: lifecycle });
      page = result.activePage ?? page;
    }
    return await page.locator('#shown').textContent();
  } finally {
    await page.context().browser()?.close();
    await browser.close();
  }
}

/** Runs the generated test of each list of steps, which expects that the page shows "Done" then. */
async function runTests(
  url: string,
  flows: Record<string, readonly Step[]>,
): Promise<{ passed: boolean; log: string }> {
  const check = { expectationIndex: 1, assertion: 'containsText' as const, locator: '#shown', value: 'Done' };
  const entry = ([name, input = {}]: Step, index: number) =>
    ({
      index,
      flowIndex: 0,
      timestamp: '2026-01-01T00:00:00.000Z',
      toolCall: { name, input },
      network: [],
      console: [],
      ...(name === 'verifyExpectation'
        ? { result: { url, snapshot: '', expectation: { ...check, status: 'met', detail: '' } } }
        : {}),
    }) as unknown as EvidenceEntry;
  // Below the repository so the generated suite resolves `playwright/test`.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  try {
    const suite = Object.entries(flows).map(([name, steps]) => ({
      name,
      entries: [...steps, ['verifyExpectation', check] as Step].map(entry),
    }));
    writeGeneratedSuite(directory, suite, { url });
    const cli = join(process.cwd(), 'node_modules/playwright/cli.js');
    return await new Promise((resolve) => {
      const args = [cli, 'test', '--reporter=line', '--fully-parallel', '--workers=3'];
      const child = spawn(process.execPath, args, { cwd: directory });
      let log = '';
      child.stdout.on('data', (chunk) => (log += chunk));
      child.stderr.on('data', (chunk) => (log += chunk));
      child.on('close', (status) => resolve({ passed: status === 0, log }));
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const html =
  (body: string): RequestListener =>
  (_request, response) =>
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>App</title>${body}`);

/** Looks complete at once, and ignores a click without a word for a while longer. */
const LATE_PAGE = html(`<button id="go">Go</button><p id="shown"></p><script>
  addEventListener('load', () => setTimeout(() => { go.onclick = () => { shown.textContent = 'Done'; }; }, 350));
</script>`);

test('the run and the generated test both wait for a page that reacts late, whichever step opens it', async () => {
  await serve(LATE_PAGE, async (url) => {
    const other: Step = ['navigate', { url: `${url}other` }];
    const stepsUpTo: Record<string, readonly Step[]> = {
      navigate: [other],
      goBack: [other, ['goBack']],
      goForward: [other, ['goBack'], ['goForward']],
      reload: [['reload']],
      openInNewTab: [['openInNewTab']],
      openTab: [['openTab']],
      reopenBrowser: [['reopenBrowser']],
    };
    assert.deepEqual(Object.keys(stepsUpTo).sort(), STEP_NAMES.filter(opensPage).sort(), 'every such step is tried');
    const flows: Record<string, readonly Step[]> = { start: [click] };
    for (const [name, steps] of Object.entries(stepsUpTo)) flows[name] = [...steps, click];

    for (const [name, steps] of Object.entries(flows))
      assert.equal(await shownInRun(url, steps), 'Done', `the run goes on too early after: ${name}`);
    const { passed, log } = await runTests(url, flows);
    assert.ok(passed, log);
  });
});

/** The copy button is disabled while the page works. The day gives its focus away once, as a page does that draws itself
 * again when something gets the focus. */
const KEYBOARD_PAGE = html(`<button id="go">Go</button><button id="copy" disabled>Copy</button>
  <button id="day">2</button><p id="shown"></p><script>
  go.onclick = () => setTimeout(() => { copy.disabled = false; }, 350);
  copy.onclick = () => { shown.textContent = 'Done'; };
  day.onclick = () => { shown.textContent = 'Done'; };
  day.addEventListener('focus', () => day.blur(), { once: true });
</script>`);

test('a key does the same in the run and in the generated test', async () => {
  await serve(KEYBOARD_PAGE, async (url) => {
    const press = (locator: string): Step => ['pressKey', { locator, key: 'Enter' }];
    const flows = { 'disabled for a while': [click, press('#copy')], 'focus given away': [press('#day')] };
    for (const [name, steps] of Object.entries(flows)) assert.equal(await shownInRun(url, steps), 'Done', name);
    const { passed, log } = await runTests(url, flows);
    assert.ok(passed, log);
  });
});

/** Shows that it is loading until its data has come. */
const LOADING_PAGE: RequestListener = (request, response) => {
  if (request.url === '/data') return response.end('[]');
  return html(`<p id="shown">Done: loading</p><script>
    fetch('/data').then(() => { shown.textContent = 'Loaded'; });
  </script>`)(request, response);
};

test('an answer that the flow delays on purpose is not waited for after a page opens', async () => {
  await serve(LOADING_PAGE, async (url) => {
    const delayed: Step[] = [['simulateLatency', { urlPattern: '**/data', delayMs: 1500 }], ['reload']];
    assert.equal(await shownInRun(url, delayed), 'Done: loading');
    const { passed, log } = await runTests(url, { delayed });
    assert.ok(passed, log);
  });
});
