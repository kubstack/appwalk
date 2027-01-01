import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ExecutionReport } from '../../../src/report/contract.js';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

const click = (name: string): ScriptedStep => ({
  type: 'tool_use',
  name: 'click',
  input: { locator: `role=button[name="${name}"]` },
});
const complete = (outcome: string): ScriptedStep => ({
  type: 'tool_use',
  name: 'flowComplete',
  input: { title: 'Browse tasks', summary: 'Tried the page.', outcome },
});
const stop: ScriptedStep = { type: 'text', text: 'Done.' };

/** Runs one persona that only reads on `html`. `writes` are the addresses that received data all the same. */
async function walk(html: string, script: ScriptedStep[], maxSteps = 6) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-only-reading-'));
  const writes: string[] = [];
  const app = createServer((request, response) => {
    if (request.method === 'POST') writes.push(request.url!);
    response.setHeader('content-type', 'text/html');
    response.end(html);
  });
  const model = scriptedModel(script);
  try {
    const { log } = await runCli(
      [
        ...['run', `http://127.0.0.1:${await listen(app)}/`, '--provider', 'anthropic', '--model', 'test-model'],
        ...['--output', join(directory, 'out'), '--max-steps', String(maxSteps)],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const report = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')) as ExecutionReport;
    return { writes, log, report, html: readFileSync(join(execution, 'report.html'), 'utf8') };
  } finally {
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test('an application that sends everything to one address is recognized, and the report says what was not tried', async () => {
  const buttons = ['Open', 'Done', 'Delete'].map((name) => `<button onclick="send()">${name}</button>`).join('');
  const { writes, log, report, html } = await walk(
    `<main><h1>Tasks</h1>${buttons}</main><script>const send = () => fetch('/update', { method: 'POST' }).catch(() => {});</script>`,
    [click('Open'), click('Done'), click('Delete'), complete('not_tested'), stop],
  );
  assert.deepEqual(writes, []);
  assert.match(log, /seems to send almost everything to one address, which the safety policy stops: POST \S+\/update/);
  assert.match(report.runs[0]!.safety.sharedAddress!, /^POST \S+\/update$/);
  assert.match(html, /<h1>No problems found, but not everything was tried<\/h1>/);
  assert.match(
    html,
    /Not tried: 3 actions[^]*Open<[^]*Done<[^]*Delete<[^]*seems to send almost everything to one address/,
  );
  assert.doesNotMatch(
    html,
    /name it in <code>safety\.allow<\/code>/,
    'allowing that address would let through everything',
  );
});

test('an application that also sends to its one address as a page opens is recognized, however many pages are opened', async () => {
  const follow = (name: string): ScriptedStep => ({
    type: 'tool_use',
    name: 'click',
    input: { locator: `role=link[name="${name}"]` },
  });
  const links = ['Board', 'List', 'Calendar', 'Team'].map((name) => `<a href="/${name}">${name}</a>`).join(' ');
  const buttons = ['Done', 'Delete', 'Archive'].map((name) => `<button onclick="send()">${name}</button>`).join(' ');
  const { log, report } = await walk(
    `<main><h1>Tasks</h1>${links} ${buttons}</main>
     <script>const send = () => fetch('/update', { method: 'POST' }).catch(() => {}); send();</script>`,
    [
      ...[follow('Board'), follow('List'), click('Done'), follow('Calendar'), click('Delete')],
      ...[follow('Team'), click('Archive'), complete('not_tested'), stop],
    ],
    9,
  );
  assert.match(log, /seems to send almost everything to one address, which the safety policy stops: POST \S+\/update/);
  assert.match(report.runs[0]!.safety.sharedAddress!, /^POST \S+\/update$/);
});

/** A shop that counts every visit and every click at an address of its own, and shows its pages without that. */
const countingShop = (count: string): string => `<main><h1>Shop</h1>
  ${['Lamps', 'Chairs', 'Tables', 'Help'].map((name) => `<a href="/${name}">${name}</a>`).join(' ')}
  ${['Prices', 'Opening hours', 'Contact'].map((name) => `<button onclick="news.textContent += '${name}'">${name}</button>`).join(' ')}
  ${['link', 'code', 'address'].map((name) => `<button>Copy ${name}</button>`).join(' ')}<p id="news"></p></main>
  <script>const count = () => { ${count} }; count(); addEventListener('click', count);</script>`;
const openPages = ['Lamps', 'Chairs', 'Tables', 'Help'].map((name): ScriptedStep => ({
  type: 'tool_use',
  name: 'click',
  input: { locator: `role=link[name="${name}"]` },
}));
const copies = ['Copy link', 'Copy code', 'Copy address'].map(click);

for (const [name, count, steps] of [
  [
    'that the page goes on without',
    "fetch('/collect', { method: 'POST' }).catch(() => {});",
    [...openPages, ...['Prices', 'Opening hours', 'Contact'].map(click), ...copies],
  ],
  ['that never get an answer', "navigator.sendBeacon('/collect', 'visit');", [...openPages, ...copies]],
] as const) {
  test(`statistics ${name} are not taken for the one address of an application`, async () => {
    const { log, report } = await walk(countingShop(count), [...steps, complete('not_tested'), stop], steps.length + 2);
    assert.match(log, /blocked/i, 'the statistics were stopped');
    assert.doesNotMatch(log, /almost everything to one address/);
    assert.equal(report.runs[0]!.safety.sharedAddress, undefined);
  });
}

test('nothing is sent as the start page opens, and a page left empty by that is no problem of the application', async () => {
  const { writes, report, html } = await walk(
    `<body><script>
      fetch('/list', { method: 'POST' }).then(() => { document.body.innerHTML = '<main><h1>Products</h1></main>'; }, () => {});
    </script></body>`,
    [{ type: 'tool_use', name: 'setViewportSize', input: { width: 900, height: 700 } }, complete('as_expected'), stop],
  );
  assert.deepEqual(writes, []);
  assert.deepEqual(report.findings, []);
  assert.match(html, /The setup stopped what the pages wanted to send[^]*POST http\S+\/list/);
});
