import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// `appwalk check` repeats what a walk had confirmed on an application that has changed since.

interface Shop {
  /** The price of each order, by its number. */
  orders: Record<number, number>;
  /** Whether the discount is taken off twice, the problem that the walk finds. */
  doubleDiscount: boolean;
  /** Whether the page says anything about the contact. */
  contact: boolean;
  /** Whether the notes are saved. */
  savesNotes: boolean;
  notes: string[];
  wide: boolean;
  /** Whether the order of somebody else opens for anyone. */
  opensOrders: boolean;
  down: boolean;
}

const fresh = (): Shop => ({
  orders: { 5: 500 },
  doubleDiscount: true,
  contact: true,
  savesNotes: true,
  notes: [],
  wide: true,
  opensOrders: true,
  down: false,
});

function shop(state: Shop): Server {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.method === 'POST') {
        if (state.savesNotes) state.notes.push(new URLSearchParams(body).get('note')!);
        return res.writeHead(303, { location: '/' }).end();
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (state.down) return res.writeHead(500).end('<h1>Error</h1>');
      if (req.url === '/wide') {
        return res.end(`<main><h1>Prices</h1><div style="width:${state.wide ? 3000 : 100}px">A table</div></main>`);
      }
      if (req.url === '/orders/6') {
        return res.end(
          `<main>${state.opensOrders ? '<h1>Order 6</h1><p>Adam Novak</p>' : '<h1>Not found</h1>'}</main>`,
        );
      }
      res.end(`<main><h1>Shop</h1><a href="/wide">Prices</a> <a href="/orders/6">Newest order</a>
        <p id="total">Total ${state.orders[5]} CZK</p><button id="use">Use the discount</button><p id="price"></p>
        <button id="ask">Contact</button><p id="answer"></p>
        <ul>${state.notes.map((note) => `<li>${note}</li>`).join('')}</ul>
        <form method="post"><input name="note" aria-label="Note"><button>Save</button></form></main>
        <script>use.onclick = () => { price.textContent = 'To pay ${state.doubleDiscount ? 800 : 900} CZK' };
        ask.onclick = () => { answer.textContent = '${state.contact ? 'Call us' : ''}' };</script>`);
    });
  });
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const click = (locator: string) => call('click', { locator });
const check = (locator: string, value: string) =>
  call('verifyExpectation', { expectationIndex: 1, assertion: 'containsText', locator, value });
const works = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });
const SCRIPT: ScriptedStep[] = [
  click('#use'),
  check('#price', 'To pay 900 CZK'),
  call('flowComplete', {
    ...{ title: 'Use the discount', summary: 'The discount is wrong', outcome: 'problem' },
    ...{ problem: 'The discount is taken off twice', failedChecks: [1], brokenExpectations: [1], pageFault: 'none' },
  }),
  click('#ask'),
  check('#answer', 'Call us'),
  works('Ask for the contact'),
  click('#ask'),
  check('#total', 'Total 500 CZK'),
  works('Look at the total'),
  call('fill', { locator: 'role=textbox[name="Note"]', value: 'Call Eva' }),
  click('role=button[name="Save"]'),
  call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="Call Eva"' }),
  works('Save a note'),
  click('role=link[name="Prices"]'),
  call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'role=heading[name="Prices"]' }),
  works('Open the prices'),
  click('role=link[name="Newest order"]'),
  call('verifyExpectation', { expectationIndex: 1, assertion: 'hidden', locator: 'text="Adam Novak"' }),
  call('flowComplete', {
    ...{ title: 'Open the order of somebody else', summary: 'It opens', outcome: 'problem' },
    ...{ problem: 'Anyone can open any order', failedChecks: [1], brokenExpectations: [], pageFault: 'none' },
  }),
  { type: 'text', text: 'Done.' },
];

const directory = mkdtempSync(join(tmpdir(), 'appwalk-check-'));
const state = fresh();
const [explored, model] = [shop(state), scriptedModel(SCRIPT)];
const servers = [explored, model];
let walk = '';

before(async () => {
  const url = `http://127.0.0.1:${await listen(explored)}/`;
  const output = join(directory, 'walk');
  const { log } = await runCli(
    [
      ...['run', url, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah', '--allow-destructive'],
      ...['--scope', 'the shop', '--expect', 'The prices are right', '--output', output, '--max-steps', '30'],
    ],
    { cwd: directory, modelPort: await listen(model) },
  );
  walk = join(output, readdirSync(output)[0]!);
  const { flows } = JSON.parse(readFileSync(join(walk, 'discovery.json'), 'utf8'));
  assert.equal(flows.length, 6, log);
  for (const flow of flows) assert.ok(flow.replayConfirmed || flow.finding?.status === 'confirmed', log);
});

after(() => {
  for (const each of servers) {
    each.closeAllConnections();
    each.close();
  }
  rmSync(directory, { recursive: true, force: true });
});

/** Checks a copy of the walk, so that the checks can run side by side. */
async function checkAgain(options: string[] = [], changeCopy: (copy: string) => void = () => {}) {
  const copy = mkdtempSync(join(directory, 'copy-'));
  cpSync(walk, copy, { recursive: true });
  changeCopy(copy);
  // A model that cannot be reached and no key: a check needs neither.
  const env = { ANTHROPIC_API_KEY: undefined };
  const { code, log } = await runCli(['check', copy, ...options], { cwd: directory, modelPort: 1, env });
  return { code, log, page: readFileSync(join(copy, 'check.html'), 'utf8') };
}

/** Checks the walk on another shop, which differs from the explored one by this. */
async function checkShop(change: Partial<Shop>, changeCopy?: (copy: string) => void) {
  const other = shop({ ...fresh(), ...change });
  servers.push(other);
  return checkAgain(['--url', `http://127.0.0.1:${await listen(other)}/`], changeCopy);
}

describe('appwalk check', { concurrency: 3 }, () => {
  test('an application that did not change has the same problems, and the rest works', async () => {
    const { code, log, page } = await checkAgain();
    assert.equal(code, 0, log);
    assert.match(log, /✗ still there +Use the discount/);
    assert.match(log, /✗ still there +The page \/wide is wider than the screen/);
    assert.match(log, /✗ still there +Open the order of somebody else/);
    assert.match(log, /✓ still works +4 flows/);
    assert.match(page, /The discount is taken off twice/);
    assert.match(page, /“To pay 800 CZK”/, 'the page says what the element said');
  });

  test('a repaired problem is gone, and what broke meanwhile is named', async () => {
    const { code, log, page } = await checkShop({
      doubleDiscount: false,
      contact: false,
      savesNotes: false,
      wide: false,
      opensOrders: false,
    });
    assert.equal(code, 1, log);
    assert.match(log, /✓ gone +Use the discount/);
    assert.match(log, /✓ gone +The page \/wide/);
    assert.match(log, /✓ gone +Open the order of somebody else/, 'what should not be shown was on no page now');
    assert.match(log, /✗ stopped working +Ask for the contact\n +looked for: “Call us”/);
    assert.match(log, /✗ stopped working +Save a note\n +looked for: “Call Eva”/, 'by the name of the walk');
    assert.match(log, /✓ still works +2 flows/);
    assert.match(page, /2 things stopped working, 3 problems are gone/);
  });

  test('other data is not called a fault', async () => {
    const { code, log } = await checkShop({ orders: { 5: 700 } });
    assert.equal(code, 3, log);
    assert.match(log, /\? cannot tell +Look at the total\n +then: “Total 500 CZK”, now: “Total 700 CZK”/);
    assert.doesNotMatch(log, /stopped working/);
  });

  test('a page that failed does not make a problem gone', async () => {
    const { code, log } = await checkShop({ down: true });
    assert.notEqual(code, 0, log);
    assert.doesNotMatch(log, /✓/);
  });

  test('a walk that does not say what it was allowed to change is repeated without changing anything', async () => {
    const { code, log } = await checkShop({}, (copy) => {
      const path = join(copy, 'discovery.json');
      const { conditions: _, ...older } = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify(older));
    });
    assert.equal(code, 3, log);
    assert.match(log, /✗ still there +Use the discount/);
    assert.match(log, /\? cannot tell +Save a note/);
  });
});
