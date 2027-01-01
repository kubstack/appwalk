import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// What a problem gets wrong is often right for a moment: a page before its styles have come, a list before its second
// entry. And what should be gone is not there until the page has loaded its data. A test that looks then would pass
// although the problem is there.

const ANSWER_MS = 300;

/** A shop with three problems until `fixed` is set: a wide table, a doubled entry, and an order that cannot be cancelled. */
function shopApplication() {
  const state = { fixed: false, nextNumber: 1003 };
  const server = createServer((req, res) => {
    const later = (type: string, body: string) =>
      setTimeout(() => res.setHeader('content-type', type).end(body), ANSWER_MS);
    if (req.url === '/table.css') return later('text/css', state.fixed ? '' : 'table { width: 3000px }');
    if (req.url === '/order') return later('text/plain', String(state.nextNumber++));
    res.setHeader('content-type', 'text/html');
    if (req.url === '/prices') {
      const styles = `document.head.insertAdjacentHTML('beforeend', '<link rel=stylesheet href=/table.css>')`;
      return res.end(`<main><h1>Prices</h1><table><tr><td>Basic</td></tr></table></main><script>${styles}</script>`);
    }
    res.end(`<main><h1>Shop</h1><a href="/prices">Prices</a><button onclick="hold()">Hold</button><ul></ul>
      <button onclick="order()">Order</button><p role="status"></p><button id="cancel" onclick="if (fixed) state.textContent = 'Cancelled'">Cancel</button><p id="state"></p></main><script>
      const fixed = ${state.fixed};
      const number = async () => (await fetch('/order', { method: 'POST' })).text();
      const hold = async () => { const add = () => document.querySelector('ul').innerHTML += '<li>Held</li>';
        add(); await number(); if (!fixed) add(); };
      const order = async () => { const placed = await number();
        document.querySelector('[role=status]').textContent = 'Order #' + placed + ' was placed';
        cancel.textContent = 'Cancel order ' + placed; };</script>`);
  });
  return { server, state };
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const click = (locator: string) => call('click', { locator });
const check = (input: Record<string, unknown>) => call('verifyExpectation', { expectationIndex: 1, ...input });
const problem = (title: string) =>
  call('flowComplete', {
    title,
    summary: title,
    outcome: 'problem',
    problem: title,
    failedChecks: [1],
    brokenExpectations: [1],
    pageFault: 'none',
  });

/** The tests of the suite that failed, by title. */
function failedTests(directory: string): Promise<string[]> {
  const cli = join(process.cwd(), 'node_modules/playwright/cli.js');
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      [cli, 'test', '--reporter=json', '--fully-parallel', '--workers=3'],
      { cwd: directory },
      (_error, stdout) => {
        const { suites } = JSON.parse(stdout) as { suites: Array<{ specs: Array<{ title: string; ok: boolean }> }> };
        resolve(suites.flatMap(({ specs }) => specs.filter(({ ok }) => !ok).map(({ title }) => title)));
      },
    ),
  );
}

test('a test of a problem fails until it is fixed, also when the page looks right for a moment', async () => {
  // Below the repository so the generated suite resolves `playwright/test`.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { server, state } = shopApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    click('role=link[name="Prices"]'),
    check({ assertion: 'fitsWidth' }),
    problem('Wide prices'),
    click('role=button[name="Hold"]'),
    check({ assertion: 'count', locator: 'role=listitem', expectedCount: 1 }),
    problem('Held twice'),
    click('role=button[name="Order"]'),
    // The test works with an order of its own from here on, under its new number.
    click('role=button[name="Cancel order 1004"]'),
    check({ assertion: 'visible', locator: 'text="Cancelled"' }),
    problem('Order not cancelled'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '7', '--allow-destructive'],
        ...['--scope', 'The shop', '--expect', 'The shop works'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { runs } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8'));
    assert.deepEqual(
      runs[0].flows.map((flow: { title: string; test?: { expected: string } }) => [flow.title, flow.test?.expected]),
      [
        ['Wide prices', 'fail'],
        ['Held twice', 'fail'],
        ['Order not cancelled', 'fail'],
      ],
      log,
    );
    assert.deepEqual(await failedTests(execution), ['Wide prices', 'Held twice', 'Order not cancelled']);
    state.fixed = true;
    assert.deepEqual(await failedTests(execution), []);
  } finally {
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Notes that come a moment after the page, are deleted a moment after the click, and stay once `broken` is set. */
function notesApplication() {
  const state = { broken: false, notes: [] as string[] };
  const server = createServer((req, res) => {
    if (req.url !== '/notes') {
      return res.setHeader('content-type', 'text/html').end(`<main><h1>Notes</h1><input aria-label="Note">
        <button onclick="send('POST')">Add</button><button onclick="send('DELETE')">Delete all</button><ul></ul></main><script>
        const list = document.querySelector('ul');
        const load = async () => { const notes = await (await fetch('/notes')).json();
          list.replaceChildren(...notes.map((text) => Object.assign(document.createElement('li'), { textContent: text }))); };
        const send = async (method) => {
          if (method === 'DELETE') await new Promise((resolve) => setTimeout(resolve, 100));
          await fetch('/notes', { method, body: method === 'POST' ? document.querySelector('input').value : undefined });
          if (method === 'POST') await load(); else list.replaceChildren(); };
        load();</script>`);
    }
    if (req.method === 'GET')
      return setTimeout(
        () => res.setHeader('content-type', 'application/json').end(JSON.stringify(state.notes)),
        ANSWER_MS,
      );
    let body = '';
    req.on('data', (data) => (body += data));
    return req.on('end', () => {
      if (req.method === 'POST') state.notes.push(body);
      else if (!state.broken) state.notes = [];
      res.end();
    });
  });
  return { server, state };
}

test('a test that something is gone lets the page save it first, and fails when it comes back with the data', async () => {
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { server, state } = notesApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    call('fill', { locator: 'role=textbox[name="Note"]', value: 'Buy oat milk' }),
    click('role=button[name="Add"]'),
    check({ assertion: 'visible', locator: 'text="Buy oat milk"' }),
    click('role=button[name="Delete all"]'),
    call('reload', {}),
    check({ assertion: 'hidden', locator: 'text="Buy oat milk"' }),
    call('flowComplete', { title: 'Delete a note', summary: 'Deleted a note.', outcome: 'as_expected' }),
  ]);
  try {
    await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'casey'],
        ...['--output', join(directory, 'out'), '--max-steps', '6', '--allow-destructive'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    assert.deepEqual(await failedTests(execution), []);
    state.broken = true;
    assert.deepEqual(await failedTests(execution), ['Delete a note']);
  } finally {
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A search that starts 700 ms after the last key and lists what it found twice until `fixed` is set. */
function searchApplication() {
  const state = { fixed: false };
  const server = createServer((req, res) => {
    if (req.url === '/search') return res.end('<li>Oat milk</li>'.repeat(state.fixed ? 1 : 2));
    return res.setHeader('content-type', 'text/html').end(`<main><h1>Shop</h1><input aria-label="Search">
      <ul><li>Oat milk</li></ul></main><script>
      let timer;
      document.querySelector('input').addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          document.querySelector('ul').innerHTML = await (await fetch('/search')).text();
        }, 700);
      });</script>`);
  });
  return { server, state };
}

test('a test of a problem after a text was filled in waits for a search that starts late', async () => {
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { server, state } = searchApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    call('fill', { locator: 'role=textbox[name="Search"]', value: 'milk' }),
    check({ assertion: 'count', locator: 'role=listitem', expectedCount: 1 }),
    problem('Found twice'),
  ]);
  try {
    await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '2'],
        ...['--scope', 'The search', '--expect', 'The search works'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    assert.deepEqual(await failedTests(execution), ['Found twice']);
    state.fixed = true;
    assert.deepEqual(await failedTests(execution), []);
  } finally {
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
