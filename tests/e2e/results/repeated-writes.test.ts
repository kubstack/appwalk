import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

/** A shop that takes an order for every click but says so only once, and a "+" button that is meant to save each click. */
function shopApplication() {
  return createServer((req, res) => {
    if (req.method === 'POST') return res.writeHead(201).end();
    res.setHeader('content-type', 'text/html');
    res.end(`<main><h1>Cart</h1>
      <button onclick="send('/orders').then(() => (said.textContent = 'Order placed'))">Order</button><p id="said"></p>
      <button onclick="pieces.value++; send('/pieces')">Add</button><input id="pieces" value="1"></main>
      <script>const send = (url) => fetch(url, { method: 'POST' });</script>`);
  });
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const clickFast = (name: string) =>
  call('burst', { action: 'click', locator: `role=button[name="${name}"]`, count: 3 });
const check = (input: Record<string, unknown>) => call('verifyExpectation', { expectationIndex: 1, ...input });
const done = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });

test('a flow that saved something several times is confirmed only with a check of how much came of it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-repeated-writes-'));
  const server = shopApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    clickFast('Order'),
    check({ assertion: 'visible', locator: 'text="Order placed"' }),
    done('Order with quick clicks'),
    // Asked how many orders that made, the agent has nothing to add.
    done('Order with quick clicks'),
    clickFast('Add'),
    check({ assertion: 'value', locator: '#pieces', value: '4' }),
    done('Add pieces with quick clicks'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'riley'],
        ...['--output', join(directory, 'out'), '--max-steps', '8', '--allow-destructive'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const [order, pieces] = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')).runs[0].flows;
    assert.equal(order.replayConfirmed, false, log);
    assert.equal(order.test, undefined);
    assert.deepEqual(order.uncheckedRepeats, [`POST ${base}/orders (3×)`]);
    assert.match(readFileSync(join(execution, 'report.html'), 'utf8'), /no check shows how many records that made/);
    assert.equal(pieces.title, 'Add pieces with quick clicks', log);
    assert.equal(pieces.replayConfirmed, true, log);
    assert.equal(pieces.uncheckedRepeats, undefined);
  } finally {
    server.closeAllConnections();
    model.closeAllConnections();
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
