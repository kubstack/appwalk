import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { devices, type Browser, type BrowserContext, type Page } from 'playwright';
import type { Persona } from '../../../src/agent/personas.js';
import { runAgentLoop } from '../../../src/agent/loop.js';
import { BrowserTracker, createBrowserLifecycle, createFlowStarter } from '../../../src/execution/browser-lifecycle.js';
import { Logger } from '../../../src/logging/logger.js';
import type { LlmProvider, ProviderTurn } from '../../../src/providers/provider.js';

// Every flow must start from the same baseline — the browser as it was right after setup — and not from
// whatever earlier flows left behind. These tests drive a real browser against a page that reports what
// storage it can see, so "left behind" is observable.

const PAGE = `<!doctype html><title>baseline</title>
<button id="dirty" onclick="localStorage.setItem('dirty', '1'); document.cookie = 'dirty=1; path=/'">Leave a mess</button>
<output id="seen"></output>
<script>
  document.getElementById('seen').textContent = 'seen: ' + Object.keys(localStorage).sort().join(',') + ' | cookies: ' + document.cookie;
</script>`;

async function withApp(
  run: (context: {
    origin: string;
    browser: Browser;
    baselineContext: BrowserContext;
    baselinePage: Page;
  }) => Promise<void>,
  persona?: Persona,
): Promise<void> {
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const lifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium', persona });
  const browser = await lifecycle.launchBrowser();
  try {
    const baselineContext = await lifecycle.createContext(browser);
    const baselinePage = await lifecycle.createPage(baselineContext);
    await baselinePage.goto(origin);
    await baselinePage.evaluate(() => {
      localStorage.setItem('baseline', '1');
      document.cookie = 'baseline=1; path=/';
    });
    await run({ origin, browser, baselineContext, baselinePage });
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

class ScriptedProvider implements LlmProvider {
  readonly starts: string[] = [];
  constructor(private readonly turns: ProviderTurn[]) {}
  async start(params: { initialInput: string }): Promise<ProviderTurn> {
    this.starts.push(params.initialInput);
    return this.turns.shift()!;
  }
  async continue(): Promise<ProviderTurn> {
    return this.turns.shift()!;
  }
}

const call = (id: string, name: string, input: Record<string, unknown>): ProviderTurn => ({
  type: 'tool_call',
  toolCall: { id, name, input },
});

test('a flow started from the baseline sees only the baseline, in a fresh context, and the old one is closed', async () => {
  const events: string[] = [];
  await withApp(async ({ origin, browser, baselineContext, baselinePage }) => {
    const lifecycle = createBrowserLifecycle({
      browsers: new BrowserTracker(),
      browserEngine: 'chromium',
      prepareContext: async () => void events.push('prepareContext'),
      preparePage: async (page) => void events.push(`preparePage:${page.url()}`),
    });
    const baseline = await baselineContext.storageState({ indexedDB: true });
    // Leave the first context in a mess: extra state and a second tab.
    await baselinePage.evaluate(() => {
      localStorage.setItem('dirty', '1');
      document.cookie = 'dirty=1; path=/';
    });
    const secondTab = await baselineContext.newPage();
    await secondTab.goto(origin);

    const startFlowPage = createFlowStarter({ lifecycle, baseline, logger: new Logger('quiet') });
    const next = await startFlowPage(baselinePage, origin);

    assert.notEqual(next.context(), baselineContext, 'the next flow gets its own context');
    assert.equal(next.context().browser(), browser, 'in the same browser');
    assert.deepEqual(events, ['prepareContext', 'preparePage:about:blank'], 'prepared before its first navigation');
    assert.equal(next.url(), origin);
    assert.equal(await next.locator('#seen').textContent(), 'seen: baseline | cookies: baseline=1');
    assert.equal(baselinePage.isClosed(), true, 'the previous flow context is closed, with every tab in it');
    assert.equal(secondTab.isClosed(), true);
  });
});

test('the persona device profile is part of the baseline of every flow', async () => {
  const persona = { name: 'Mia', devicePreset: 'iPhone 13' } as Persona;
  await withApp(async ({ origin, baselineContext, baselinePage }) => {
    const lifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium', persona });
    const baseline = await baselineContext.storageState({ indexedDB: true });
    const next = await createFlowStarter({ lifecycle, baseline, logger: new Logger('quiet') })(baselinePage, origin);

    assert.equal(next.viewportSize()?.width, devices['iPhone 13']!.viewport.width);
  }, persona);
});

test('the agent loop starts every later flow from the baseline, not from what the previous flow left behind', async () => {
  await withApp(async ({ origin, baselineContext, baselinePage }) => {
    const lifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium' });
    const baseline = await baselineContext.storageState({ indexedDB: true });
    await baselinePage.reload();
    const provider = new ScriptedProvider([
      call('1', 'click', { locator: '#dirty' }),
      call('2', 'flowComplete', { outcome: 'as_expected', summary: 'Left a mess' }),
      { type: 'text', text: 'done' },
    ]);

    const result = await runAgentLoop(baselinePage, provider, {
      maxSteps: 5,
      startFlowPage: createFlowStarter({ lifecycle, baseline, logger: new Logger('quiet') }),
    });

    assert.equal(result.flows.length, 1);
    assert.equal('startStorageState' in result.flows[0]!, false, 'a flow no longer carries a start state of its own');
    assert.match(provider.starts[0]!, /seen: baseline \| cookies: baseline=1/);
    assert.match(provider.starts[1]!, /seen: baseline \| cookies: baseline=1/, 'flow 2 starts from the baseline');
    assert.doesNotMatch(provider.starts[1]!, /seen:[^\n]*dirty/, 'nothing the first flow wrote is visible');
    assert.notEqual(result.finalPage, baselinePage);
    assert.equal(result.finalPage.url(), origin);
    assert.equal(baselinePage.isClosed(), true);
  });
});

test('a flow that ends offline does not break the next flow', async () => {
  await withApp(async ({ baselineContext, baselinePage }) => {
    const lifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium' });
    const baseline = await baselineContext.storageState({ indexedDB: true });
    const provider = new ScriptedProvider([
      call('1', 'setOffline', { offline: true }),
      call('2', 'flowComplete', { outcome: 'as_expected', summary: 'Went offline' }),
      { type: 'text', text: 'done' },
    ]);

    const result = await runAgentLoop(baselinePage, provider, {
      maxSteps: 5,
      startFlowPage: createFlowStarter({ lifecycle, baseline, logger: new Logger('quiet') }),
    });

    assert.equal(result.flows.length, 1);
    assert.match(provider.starts[1]!, /seen: baseline/, 'the next flow loaded normally in a context that is online');
  });
});

test('a network arm and a viewport from one flow do not leak into the next', async () => {
  await withApp(async ({ baselineContext, baselinePage }) => {
    const lifecycle = createBrowserLifecycle({ browsers: new BrowserTracker(), browserEngine: 'chromium' });
    const baseline = await baselineContext.storageState({ indexedDB: true });
    const provider = new ScriptedProvider([
      call('1', 'setViewportSize', { width: 320, height: 480 }),
      // Armed last: an unused arm is only discarded by the next tool action, and flowComplete is not one.
      call('2', 'simulateFailure', { urlPattern: '**/*', mode: '500' }),
      call('3', 'flowComplete', { outcome: 'as_expected', summary: 'Armed a failure and shrank the window' }),
      { type: 'text', text: 'done' },
    ]);

    const result = await runAgentLoop(baselinePage, provider, {
      maxSteps: 6,
      startFlowPage: createFlowStarter({ lifecycle, baseline, logger: new Logger('quiet') }),
    });

    assert.match(provider.starts[1]!, /seen: baseline/, "the armed 500 did not answer the next flow's first request");
    assert.doesNotMatch(provider.starts[1]!, /simulated failure/);
    assert.notEqual(result.finalPage.viewportSize()?.width, 320, 'the next flow is not stuck at the previous viewport');
  });
});
