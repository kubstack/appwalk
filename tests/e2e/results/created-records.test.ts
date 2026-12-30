import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// An application numbers what it creates, so a flow gets another number each time it runs again, while the record of the
// explored run is still there. Replay and the generated test have to work with the new record, not with that one.

interface Order {
  number: number;
  customer: string;
  paid: boolean;
}

/** Orders on one page. `/quiet` says only that something was saved, `/` names the new order too. */
function shopApplication(nextNumber: number) {
  const orders: Order[] = [];
  const opened: number[] = [];
  const settings = { saves: true };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const [, area, id, action] = req.url!.split('/');
      const json = (value: unknown) => res.end(JSON.stringify(value));
      const order = orders.find(({ number }) => number === Number(id));
      if (area === 'orders') {
        opened.push(Number(id));
        res.setHeader('content-type', 'text/html');
        return res.end(order ? `<h1>Order #${id}</h1><p>State: ${order.paid ? 'paid' : 'pending'}</p>` : 'Not found');
      }
      if (area !== 'api') {
        res.setHeader('content-type', 'text/html');
        return res.end(`<main><h1>Orders</h1><label>Customer <input id="customer"></label>
          <button onclick="place()">Place order</button><p role="status"></p><table><tbody></tbody></table></main><script>
          const status = document.querySelector('[role=status]');
          const send = async (method, path, value) => (await fetch('/api' + path, { method, body: value })).json();
          const show = async () => { document.querySelector('tbody').innerHTML = (await send('GET', '')).map((order) =>
            '<tr><td>INV-2027-' + order.number + '</td><td>' + order.customer + '</td><td>' + (order.paid ? 'paid'
            : '<button aria-label="Pay INV-2027-' + order.number + '" onclick="pay(' + order.number + ')">Pay</button>') +
            '</td><td><button aria-label="Delete INV-2027-' + order.number + '" onclick="drop(' + order.number + ')">x</button></td></tr>').join(''); };
          const place = async () => { const order = await send('POST', '', customer.value); customer.value = '';
            status.textContent = location.pathname === '/quiet' ? 'Order saved' : 'Order #' + order.number + ' was placed'; show(); };
          const pay = async (number) => { await send('POST', '/' + number + '/pay'); status.textContent = 'Paid'; show(); };
          const drop = async (number) => { await send('DELETE', '/' + number); status.textContent = 'Deleted'; show(); };
          show();</script>`);
      }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && action === 'pay') order!.paid = true;
      else if (req.method === 'POST') {
        const created = { number: nextNumber++, customer: body, paid: false };
        if (settings.saves) orders.push(created);
        return json(created);
      }
      if (req.method === 'DELETE') orders.splice(orders.indexOf(order!), 1);
      json(orders);
    });
  });
  return { server, orders, opened, settings };
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const click = (name: string) => call('click', { locator: `role=button[name="${name}"]` });
const check = (assertion: string, locator: string) =>
  call('verifyExpectation', { expectationIndex: 1, assertion, locator });
const done = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });

function runSuite(directory: string, ...options: string[]): Promise<{ status: unknown; output: string }> {
  const child = spawn(
    process.execPath,
    [join(process.cwd(), 'node_modules/playwright/cli.js'), 'test', '--reporter=list', '--workers=1', ...options],
    { cwd: directory, env: process.env },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, output })));
}

test('a flow works with the record it created under its new number, in the replay and in its test', async () => {
  // Below the repository so the generated suite resolves `playwright/test`.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { server, orders, opened, settings } = shopApplication(1003);
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    // The message says the number. The old order is still there with the same button, or paid and without it.
    click('Place order'),
    click('Pay INV-2027-1003'),
    check('visible', 'text="Paid"'),
    done('Pay a new order'),
    // Its address holds the number too.
    click('Place order'),
    call('navigate', { url: `${base}/orders/1004` }),
    check('visible', 'text="State: pending"'),
    check('visible', 'role=heading[name="Order #1004"]'),
    done('Open a new order'),
    // Other orders remain, so only the right number shows that this one is gone.
    click('Place order'),
    click('Delete INV-2027-1005'),
    check('hidden', 'text="INV-2027-1005"'),
    done('Delete a new order'),
    // Nothing says the number, but the row has a name that the flow typed.
    call('navigate', { url: `${base}/quiet` }),
    call('fill', { locator: '[id="customer"]', value: 'Garden Club' }),
    click('Place order'),
    click('Pay INV-2027-1006'),
    check('visible', 'text="Paid"'),
    done('Pay the order of a customer'),
    // Nothing tells the new row from others but that it was not there before.
    call('navigate', { url: `${base}/quiet` }),
    click('Place order'),
    click('Pay INV-2027-1007'),
    check('visible', 'text="Paid"'),
    done('Pay an order without a name'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '19', '--allow-destructive'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { flows } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')).runs[0];
    assert.deepEqual(
      flows.map((flow: { title: string; replayConfirmed: boolean }) => [flow.title, flow.replayConfirmed]),
      [
        ['Pay a new order', true],
        ['Open a new order', true],
        ['Delete a new order', true],
        ['Pay the order of a customer', true],
        ['Pay an order without a name', true],
      ],
      log,
    );
    // Exploring used 1003 to 1007, so the replays created 1008 to 1012.
    assert.deepEqual(opened, [1004, 1009], 'the replay opened its own order');
    assert.deepEqual(
      orders.filter(({ paid }) => paid).map(({ number }) => number),
      [1003, 1006, 1007, 1008, 1011, 1012],
      'the replays paid their own orders',
    );
    assert.deepEqual(
      orders.map(({ number }) => number).filter((number) => number === 1005 || number === 1010),
      [],
    );

    // Written again from the stored evidence, the suite reads the numbers the same way.
    await runCli(['generate', execution, '--output', join(directory, 'again')], { cwd: directory, modelPort: 0 });
    const again = join(directory, 'again', readdirSync(join(directory, 'again'))[0]!);
    for (const file of ['discovered.spec.ts', 'created-number.ts'])
      assert.equal(readFileSync(join(again, file), 'utf8'), readFileSync(join(execution, file), 'utf8'));

    writeFileSync(join(execution, 'package.json'), '{"type":"module"}');
    const { status, output } = await runSuite(execution);
    assert.equal(status, 0, output);
    assert.match(output, /1 skipped[\s\S]*4 passed/, 'only the last flow has nothing to read the number from');

    settings.saves = false;
    const broken = await runSuite(execution, '--grep', 'Pay a new order');
    assert.match(broken.output, /1 failed/, `the orders of earlier runs must not make it pass\n${broken.output}`);
  } finally {
    server.closeAllConnections();
    model.closeAllConnections();
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
