import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';
import { call } from './problem-report.js';

/** The browser processes that this test file started, and no other one on the computer. */
function ownProcesses(): Array<{ pid: number; args: string }> {
  const processes = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => {
      const [, pid, parent, args] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)!;
      return { pid: Number(pid), parent: Number(parent), args: args! };
    });
  const descendsFromHere = (pid: number): boolean => {
    const found = processes.find((candidate) => candidate.pid === pid);
    return found !== undefined && (found.parent === process.pid || descendsFromHere(found.parent));
  };
  return processes.filter(({ pid, args }) => /chrom|headless/i.test(args) && descendsFromHere(pid));
}

function kill(isMeant: (args: string) => boolean): void {
  for (const { pid, args } of ownProcesses()) if (isMeant(args)) process.kill(pid, 'SIGKILL');
}

const killBrowser = () => kill((args) => !args.includes('--type='));

/** The page crashes while it handles the click. It waits for the answer, so the click cannot be over before. Running it
 * out of memory would take a slow computer longer than the time after which a page counts as frozen. */
const CRASHING: Shop = {
  onExport: "const request = new XMLHttpRequest(); request.open('GET', '/export', false); request.send();",
  onRequest: () => kill((args) => args.includes('--type=renderer')),
};

interface Shop {
  /** What the button "Export" does. */
  onExport?: string;
  /** Called before the start page is answered, with how many times it was asked for. */
  onStart?: (count: number) => void;
  /** What the page gets when it asks for the export. */
  onRequest?: () => string | void;
}

/** Walks through a shop as the given persona, with a model that sends the given steps one after the other. */
async function walk(shop: Shop, script: ScriptedStep[], maxSteps: number, options: string[] = []) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-broken-'));
  let starts = 0;
  const app = createServer((req, res) => {
    if (req.url === '/export') {
      return res.end(shop.onRequest?.());
    }
    if (req.url === '/') shop.onStart?.(++starts);
    res.setHeader('content-type', 'text/html');
    return res.end(`<main><h1>Shop</h1><p></p>
      <button onclick="document.querySelector('p').textContent = 'In the cart'">Buy</button>
      <button id="export">Export</button></main>
      <script>document.querySelector('#export').onclick = () => { ${shop.onExport ?? ''} };</script>`);
  });
  const requests: string[] = [];
  const model = scriptedModel(script, (_headers, body) => requests.push(body));
  try {
    const base = `http://127.0.0.1:${await listen(app)}/`;
    const output = join(directory, 'out');
    const { code, log } = await runCli(
      [
        ...['run', base, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', output, '--max-steps', String(maxSteps), ...options],
      ],
      { cwd: directory, modelPort: await listen(model), timeoutMs: 150_000 },
    );
    const execution = join(output, readdirSync(output)[0]!);
    const json = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8'));
    const html = readFileSync(join(execution, 'report.html'), 'utf8');
    return { code, log, json, run: json.runs[0], html, requests };
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const exporting = call('click', { locator: 'role=button[name="Export"]' });
const buying = (title: string) => [
  call('click', { locator: 'role=button[name="Buy"]' }),
  call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="In the cart"' }),
  call('flowComplete', { title, summary: title, outcome: 'as_expected' }),
];
const flowsOf = (run: { flows: Array<{ title: string; replayConfirmed: boolean }> }) =>
  run.flows.map(({ title, replayConfirmed }) => [title, replayConfirmed]);

test('a page that crashes again is a confirmed problem with its action, and the persona goes on', async () => {
  const { json, run, html, code, log } = await walk(CRASHING, [exporting, ...buying('Buy a thing')], 3, [
    '--screenshots',
  ]);
  assert.deepEqual(
    json.findings.map(({ status, title, summary }: Record<string, string>) => ({ status, title, summary })),
    [
      {
        status: 'confirmed',
        title: 'The page / crashed',
        summary: 'The browser could not show it any more. The last action was: Click role=button[name="Export"].',
      },
    ],
    log,
  );
  assert.deepEqual(
    flowsOf(run),
    [
      ['The page / crashed', false],
      ['Buy a thing', true],
    ],
    log,
  );
  assert.equal(run.error, undefined);
  assert.equal(code, 1, log);
  assert.match(html, /<b>Reproduced<\/b>/);
});

test('every later flow is told what broke a page, not only the one right after it', async () => {
  const { run, requests, log } = await walk(
    CRASHING,
    [exporting, ...buying('Buy a thing'), ...buying('Buy another thing')],
    5,
  );
  assert.equal(run.flows.length, 3, log);
  const starts = requests.filter((body) => (JSON.parse(body) as { messages: unknown[] }).messages.length === 1);
  assert.deepEqual(
    starts.map((body) => /broke the page.*Click role=button\[name=\\"Export\\"\].*Do not do them again/s.test(body)),
    [false, true, true],
  );
});

test('a page that froze only while it was explored is left to check', async () => {
  // The server tells the page to freeze only once. It answers the click first, so the next step finds it frozen.
  let told = 0;
  const { json, run, log } = await walk(
    {
      onExport: `fetch('/export').then((answer) => answer.text()).then((text) => setTimeout(() => {
        if (text) for (;;);
        document.querySelector('p').textContent = 'Exported';
      }, 1500));`,
      onRequest: () => (told++ === 0 ? 'freeze' : ''),
    },
    [exporting, call('waitFor', { locator: 'text="Exported"' }), ...buying('Buy a thing')],
    4,
  );
  assert.deepEqual(
    json.findings.map(({ status, summary, failure }: Record<string, string>) => ({ status, summary, failure })),
    [
      {
        status: 'suspected',
        summary:
          'The page / stopped responding. It did not answer for 15 seconds. The last action was: Wait for element text="Exported".',
        failure: 'The page did not break again when Appwalk repeated the steps.',
      },
    ],
    log,
  );
  assert.deepEqual(
    flowsOf(run),
    [
      ['The page / stopped responding', false],
      ['Buy a thing', true],
    ],
    log,
  );
});

test('a browser that is gone while exploring cuts one flow short, blames nobody and is told in the report', async () => {
  const { json, run, html, code, log } = await walk(
    { onExport: "fetch('/export')", onRequest: killBrowser },
    [...buying('Buy a thing'), exporting, ...buying('Buy another thing')],
    5,
  );
  assert.deepEqual(
    flowsOf(run),
    [
      ['Buy a thing', true],
      ['Cut short: the browser was gone', false],
      ['Buy another thing', true],
    ],
    log,
  );
  assert.deepEqual(json.findings, [], log);
  assert.deepEqual(run.browserLosses, [{ phase: 'exploration', flowIndex: 2 }]);
  assert.match(html, /The browser was gone while flow 2 was explored/);
  assert.equal(code, 3, log);
});

test('a browser that is gone while a flow is repeated costs none of the flows their confirmation', async () => {
  // Two flows are explored, then the first one is repeated.
  const { run, code, log } = await walk(
    { onStart: (count) => count === 3 && killBrowser() },
    [...buying('Buy a thing'), ...buying('Buy another thing')],
    4,
  );
  assert.deepEqual(
    flowsOf(run),
    [
      ['Buy a thing', true],
      ['Buy another thing', true],
    ],
    log,
  );
  assert.deepEqual(run.browserLosses, [{ phase: 'replay', flowIndex: 1 }]);
  assert.equal(code, 0, log);
});
