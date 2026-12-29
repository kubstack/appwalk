import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';
import { installDestructiveActionGuard } from '../../../src/safety/guard.js';
import { createOriginPolicy } from '../../../src/safety/origin-policy.js';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

// A block rule is applied to the URL a request is made to. A redirect makes the next request without asking the
// browser's route handler again, so what the redirect leads to has to be checked where it can be: in `apiRequest`,
// which follows redirects itself, and, after the fact, in what the browser did.

interface App {
  base: string;
  hits: string[];
  headersSeen: Array<string | undefined>;
  /** Where `/external` redirects to. */
  externalTarget: string;
  close(): void;
}

async function startApp(): Promise<App> {
  const hits: string[] = [];
  const headersSeen: Array<string | undefined> = [];
  const app = { externalTarget: '/ok' };
  const server = createServer((req, res) => {
    hits.push(req.url ?? '');
    headersSeen.push(req.headers['x-probe'] as string | undefined);
    const redirect = (to: string, status = 302) => {
      res.writeHead(status, { location: to });
      res.end();
    };
    switch (req.url) {
      case '/redir':
        return redirect('/danger/logout');
      case '/relative':
        return redirect('danger/logout');
      case '/chain-a':
        return redirect('/chain-b');
      case '/chain-b':
        return redirect('/danger/logout');
      case '/fine':
        return redirect('/ok');
      case '/external':
        return redirect(app.externalTarget);
      case '/loop':
        return redirect('/loop');
      default:
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(
          '<main><a id="link" href="/redir">go</a><a id="fine" href="/fine">fine</a><button id="fetch" onclick="fetch(\'/chain-a\')">f</button></main>',
        );
    }
  });
  const port = await listen(server);
  return {
    base: `http://127.0.0.1:${port}`,
    hits,
    headersSeen,
    get externalTarget() {
      return app.externalTarget;
    },
    set externalTarget(value: string) {
      app.externalTarget = value;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

function policy(app: App) {
  const blocked: string[] = [];
  const redirected: string[] = [];
  return {
    blocked,
    redirected,
    safety: {
      allowDestructive: false,
      config: { block: [`${app.base}/danger/**`], allow: [] },
      originPolicy: createOriginPolicy(app.base),
      onBlocked: (request: { url: string }) => blocked.push(request.url),
      onRedirectedPastRule: (request: { url: string }) => redirected.push(request.url),
    },
  };
}

test('apiRequest refuses a redirect to a blocked URL, and the blocked URL is never requested', async () => {
  const app = await startApp();
  const { safety, blocked } = policy(app);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [start, via] of [
      ['/redir', '/redir'],
      ['/relative', '/relative'],
      ['/chain-a', '/chain-a'],
    ] as const) {
      app.hits.length = 0;
      blocked.length = 0;
      await assert.rejects(
        executeToolCall(
          page,
          { id: '1', name: 'apiRequest', input: { method: 'GET', url: app.base + start } },
          undefined,
          { safety },
        ),
        new RegExp(
          `apiRequest: blocked by safety policy: GET .*/danger/logout \\(reached by redirect from .*${via}\\)`,
        ),
        start,
      );
      assert.ok(!app.hits.includes('/danger/logout'), `${start}: the blocked URL was requested`);
      assert.deepEqual(blocked, [`${app.base}/danger/logout`], start);
    }
  } finally {
    await browser.close();
    app.close();
  }
});

test('apiRequest follows a redirect to an allowed URL and says where it ended', async () => {
  const app = await startApp();
  const { safety } = policy(app);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const result = await executeToolCall(
      page,
      { id: '1', name: 'apiRequest', input: { method: 'GET', url: `${app.base}/fine` } },
      undefined,
      { safety },
    );
    assert.match(
      result.snapshot,
      new RegExp(`API GET ${app.base}/fine -> 200 .* after 1 redirect, ending at ${app.base}/ok`),
    );
  } finally {
    await browser.close();
    app.close();
  }
});

test('apiRequest stops a redirect loop instead of following it for ever', async () => {
  const app = await startApp();
  const { safety } = policy(app);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await assert.rejects(
      executeToolCall(
        page,
        { id: '1', name: 'apiRequest', input: { method: 'GET', url: `${app.base}/loop` } },
        undefined,
        { safety },
      ),
      /apiRequest: more than 20 redirects/,
    );
    assert.equal(app.hits.filter((hit) => hit === '/loop').length, 21);
  } finally {
    await browser.close();
    app.close();
  }
});

test("a redirect to another origin is held to the allowed origins, and the agent's headers do not follow it", async () => {
  const app = await startApp();
  const elsewhere = await startApp();
  const sendTo = `${app.base}/external`;
  app.externalTarget = `${elsewhere.base}/ok`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const strict = { ...policy(app).safety };
    await assert.rejects(
      executeToolCall(page, { id: '1', name: 'apiRequest', input: { method: 'GET', url: sendTo } }, undefined, {
        safety: strict,
      }),
      /apiRequest redirect: http:\/\/127\.0\.0\.1:\d+ is outside the allowed origins/,
    );
    assert.deepEqual(elsewhere.hits, [], 'the other origin was never contacted');

    const allowed = { ...strict, originPolicy: createOriginPolicy(app.base, [elsewhere.base]) };
    const result = await executeToolCall(
      page,
      { id: '2', name: 'apiRequest', input: { method: 'GET', url: sendTo, headers: { 'x-probe': 'secret' } } },
      undefined,
      { safety: allowed },
    );
    assert.match(result.snapshot, /-> 200/);
    assert.deepEqual(elsewhere.headersSeen, [undefined], 'a header chosen for one origin is not sent to another');
  } finally {
    await browser.close();
    app.close();
    elsewhere.close();
  }
});

test('a redirect the browser follows to a blocked URL is reported, not hidden, and not counted as blocked', async () => {
  const app = await startApp();
  const { safety, blocked, redirected } = policy(app);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await installDestructiveActionGuard(context, safety);
    const page = await context.newPage();
    await page.goto(`${app.base}/`);

    await page.click('#fine');
    await page.waitForURL('**/ok');
    assert.deepEqual(redirected, [], 'a redirect to an allowed URL is nothing to report');

    await page.goto(`${app.base}/`);
    await page.click('#link');
    await page.waitForURL('**/danger/logout');
    assert.deepEqual(redirected, [`${app.base}/danger/logout`]);
    assert.deepEqual(blocked, [], 'the rule did not stop it, so it is not a block');
    assert.ok(app.hits.includes('/danger/logout'), 'the limit being reported: the request was made');

    redirected.length = 0;
    await page.goto(`${app.base}/`);
    await page.click('#fetch');
    await page.waitForTimeout(300);
    assert.deepEqual(redirected, [`${app.base}/danger/logout`], 'a redirect chain behind a fetch is seen too');
  } finally {
    await browser.close();
    app.close();
  }
});

test('the real command reports a redirect that carried a request past a block rule', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-redirect-'));
  const app = await startApp();
  const model = scriptedModel([
    { type: 'tool_use', name: 'click', input: { locator: '#link' } },
    { type: 'text', text: 'done' },
  ]);
  const modelPort = await listen(model);
  try {
    const rules = join(directory, 'safety.json');
    writeFileSync(rules, JSON.stringify({ block: [`${app.base}/danger/**`] }));
    const output = join(directory, 'out');
    const { log } = await runCli(
      [
        'explore',
        `${app.base}/`,
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        output,
        '--max-steps',
        '3',
        '--safety-config',
        rules,
      ],
      { cwd: directory, modelPort },
    );
    const [execution] = readdirSync(output);
    const report = JSON.parse(readFileSync(join(output, execution!, 'report.json'), 'utf8'));
    assert.equal(report.summary.redirectedPastRules, 1, log);
    assert.equal(report.summary.safetyBlockedRequests, 0, 'it was not blocked');
    assert.deepEqual(
      report.runs[0].safety.redirectSamples.map(
        (sample: { method: string; url: string }) => `${sample.method} ${sample.url}`,
      ),
      [`GET ${app.base}/danger/logout`],
    );
    assert.match(log, /redirected past rule\s+1 request\(s\) reached a blocked URL/);
    assert.match(log, /A redirect reached a blocked URL and was not stopped: GET /);
    const html = readFileSync(join(output, execution!, 'report.html'), 'utf8');
    assert.match(html, /1 request reached a blocked URL through a redirect/);
  } finally {
    model.closeAllConnections();
    model.close();
    app.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
