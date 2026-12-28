import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';

const CLI = resolve('src/cli/index.ts');
const TSX = import.meta.resolve('tsx');
const PASSWORD = 'open-sesame-42';

interface Chat {
  site: string;
  /** The addresses of the site that received data. */
  writes: string[];
  /** One command, run as a program of its own, as an assistant runs it. */
  run: (...command: string[]) => Promise<{ text: string; failed: boolean }>;
  act: (action: string, input?: Record<string, unknown>) => Promise<string>;
  /** One program that stays open and gets its commands as lines. Returns all it printed. */
  type: (command: string, lines: string[]) => Promise<string>;
}

/** An area behind a login, with a page that shows what its API answers. */
function accountPages(request: IncomingMessage, response: ServerResponse): void {
  if (request.method === 'POST') {
    let form = '';
    request.on('data', (chunk) => (form += chunk));
    request.on('end', () => {
      const cookie = form.includes(`password=${PASSWORD}`) ? { 'set-cookie': 'session=open; Path=/' } : undefined;
      response.writeHead(303, { location: '/account', ...cookie }).end();
    });
    return;
  }
  if (request.url === '/account/api/order') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ item: 'Lamp', status: 'Paid' }));
    return;
  }
  response.setHeader('content-type', 'text/html');
  if (!request.headers.cookie?.includes('session=open')) {
    response.end(
      '<main><h1>Sign in</h1><form method="post" action="/account"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button>Sign in</button></form></main>',
    );
    return;
  }
  response.end(`<main><h1>Your account</h1><button>Show order</button><h2></h2><p role="status"></p><script>
    document.querySelector('button').onclick = async () => {
      const order = await (await fetch('/account/api/order')).json();
      document.querySelector('h2').textContent = order.item;
      document.querySelector('p').textContent = order.status;
    };
  </script></main>`);
}

/** Runs the commands with a home and a working folder of their own, so nothing is shared between tests. */
async function withChat(use: (chat: Chat) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'appwalk-chat-'));
  const writes: string[] = [];
  const app = createServer((request, response) => {
    if (request.url?.startsWith('/account')) return accountPages(request, response);
    if (request.method === 'POST') writes.push(request.url ?? '');
    response.setHeader('content-type', 'text/html');
    response.end(
      request.url === '/order'
        ? '<main><h1>Order 1</h1><p role="status">Paid</p></main>'
        : '<main><h1>Orders</h1><a href="/order">Open order</a><form method="post" action="/cart"><button>Add</button></form></main>',
    );
  });
  await new Promise<void>((listening) => app.listen(0, '127.0.0.1', listening));
  const site = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const run: Chat['run'] = (...command) =>
    new Promise((done) => {
      const env = { ...process.env, HOME: home, USERPROFILE: home };
      execFile(process.execPath, ['--import', TSX, CLI, 'chat', ...command], { cwd: home, env }, (error, stdout) =>
        done({ text: stdout, failed: error !== null }),
      );
    });
  const act: Chat['act'] = async (action, input = {}) => (await run('act', action, JSON.stringify(input))).text;
  const type: Chat['type'] = (command, lines) =>
    new Promise((done) => {
      const env = { ...process.env, HOME: home, USERPROFILE: home };
      const program = spawn(process.execPath, ['--import', TSX, CLI, 'chat', ...command.split(' ')], {
        cwd: home,
        env,
      });
      let printed = '';
      program.stdout.on('data', (chunk) => (printed += chunk));
      program.on('exit', () => done(printed));
      program.stdin.write(`${lines.join('\n')}\n`);
    });
  try {
    await use({ site, writes, run, act, type });
  } finally {
    await run('stop');
    app.closeAllConnections();
    app.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const openOrder = { locator: 'role=link[name="Open order"]' };
const paid = { expectationIndex: 1, assertion: 'containsText', locator: 'role=status', value: 'Paid' };
const asExpected = { title: 'Open an order', summary: 'Opened an order.', outcome: 'as_expected' };
const problem = {
  title: 'Order',
  summary: 'No way back.',
  outcome: 'problem',
  problem: 'The order has no way back.',
};

// Every command is a program of its own, which takes a while to start, so the walks run side by side.
describe('appwalk chat', { concurrency: true }, () => {
  test('an assistant prepares a walk, leads it command by command and gets the result, the report and the tests', async () => {
    await withChat(async ({ site, run, act }) => {
      assert.match((await run('start')).text, /Nothing is prepared/);
      assert.match((await run('look')).text, /There is no walk/);
      const settings = { url: `${site}/`, scope: 'Look at an order', runs: [{ persona: 'noah' }] };
      assert.match((await run('prepare', JSON.stringify(settings))).text, /Scope: Look at an order\n/);

      const started = await run('start');
      assert.match(started.text, /Look at an order[\s\S]*- flowComplete:[\s\S]*Open order/);
      assert.match((await run('start')).text, /already running/);

      const opened = await act('click', openOrder);
      assert.match(opened, /Order 1/);
      assert.equal((await run('look')).text, opened, 'a lost answer can be read again');
      assert.match((await run('look', 'full')).text, /- flowComplete:[\s\S]*Order 1/, 'and so can all said before it');
      assert.match(await act('verifyExpectation', paid), /The page is unchanged\.[\s\S]*Expectation 1: met/);
      await act('flowComplete', asExpected);

      const { text } = await run('finish');
      assert.match(text, /## Confirmed problems\nNone\.[\s\S]*Open an order: works, and worked again/);
      const report = /^Report: (.*)$/m.exec(text)![1]!;
      assert.match(readFileSync(report, 'utf8'), /Open an order/);
      assert.match(text, /1 Playwright test\(s\)/);
      assert.ok(existsSync(join(dirname(report), 'discovered.spec.ts')));
      assert.equal((await run('look')).text, text, 'the result stays after the walk has ended');
    });
  });

  test('personas take turns, and one that used up its actions is not ended twice', async () => {
    await withChat(async ({ site, run, act }) => {
      const runs = [
        { persona: 'noah', maxSteps: 2 },
        { persona: 'mia', scope: 'Orders on a phone' },
      ];
      await run('prepare', JSON.stringify({ url: `${site}/`, runs, screenshots: true }));
      assert.match((await run('start')).text, /Picture of the page, look at it: .*page\.jpg/);
      await act('click', openOrder);
      await act('verifyExpectation', paid);
      assert.match(await act('flowComplete', problem), /the next one starts[\s\S]*Orders on a phone[\s\S]*Open order/);

      const again = await run('finish');
      assert.equal(again.failed, true);
      assert.match(again.text, /has already ended by itself/);

      const { text } = await run('stop');
      assert.match(text, /to check by hand\n1\. The order has no way back\.\n\s+Found by: Noah, the Newcomer/);
      assert.match(text, /start at http:\S+\n\s+1\) Click role=link\[name="Open order"\]/);
      assert.match(text, /stopped before the end/);
    });
  });

  test('one program can take all commands and ends together with the walk', async () => {
    await withChat(async ({ site, run, type }) => {
      await run('prepare', JSON.stringify({ url: `${site}/`, runs: [{ persona: 'noah' }] }));
      const printed = await type('start here', [
        `act click ${JSON.stringify(openOrder)}`,
        `act verifyExpectation ${JSON.stringify(paid)}`,
        `act flowComplete ${JSON.stringify(asExpected)}`,
        'finish',
      ]);
      assert.match(printed, /Order 1[\s\S]*Expectation 1: met[\s\S]*Open an order: works, and worked again/);
    });
  });

  test('a signed-in walk tries changed server responses that the assistant proposes', async () => {
    await withChat(async ({ site, run, act }) => {
      const auth = { email: 'buyer@shop.test', password: PASSWORD };
      const settings = { url: `${site}/account`, auth, runs: [{ persona: 'rosa' }], responses: { maxVariants: 1 } };
      const prepared = await run('prepare', JSON.stringify(settings));
      assert.match(prepared.text, /Signs in as: buyer@shop\.test\n/);
      assert.match((await run('start')).text, /Your account/);
      await act('click', { locator: 'role=button[name="Show order"]' });
      await act('verifyExpectation', { ...paid, locator: 'role=heading[name="Lamp"]', value: 'Lamp' });
      await act('flowComplete', { ...asExpected, title: 'See an order' });

      assert.match((await run('finish')).text, /"variants"[\s\S]*Send this JSON as the input of `act propose`/);
      const variant = {
        name: 'Cancelled order',
        sourceMethod: 'GET',
        sourceUrl: `${site}/account/api/order`,
        patches: [{ path: '$.status', value: 'Cancelled' }],
        expectation: { assertion: 'containsText', locator: 'role=status', value: 'Cancelled' },
        reason: 'Another status',
      };
      const text = await act('propose', { variants: [variant], reason: '' });
      assert.match(
        text,
        /See an order: works, and worked again[\s\S]*Cancelled order: the page showed what was expected/,
      );
      const report = /^Report: (.*)$/m.exec(text)![1]!;
      for (const seen of [prepared.text, text, readFileSync(report, 'utf8')]) assert.ok(!seen.includes(PASSWORD));
    });
  });

  test('a site is changed only as far as the setup says', async () => {
    await withChat(async ({ site, writes, run, act }) => {
      const walk = async (safety?: Record<string, unknown>) => {
        await run('prepare', JSON.stringify({ url: `${site}/`, runs: [{ persona: 'noah' }], safety }));
        await run('start');
        await act('click', { locator: 'role=button[name="Add"]' });
        await run('stop');
      };
      await walk();
      assert.deepEqual(writes, []);
      await walk({ allow: [`${site}/cart`] });
      assert.deepEqual(writes, ['/cart']);
    });
  });
});
