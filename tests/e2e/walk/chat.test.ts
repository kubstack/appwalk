import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs';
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
  /** What was loaded from the same server under another name, which makes it another site to a browser. */
  fromOtherSite: string[];
  /** One command, run as a program of its own, as an assistant runs it. */
  call: (...command: string[]) => Promise<{ text: string; failed: boolean }>;
  /** The same for the walk prepared last, whose name it adds. */
  run: Chat['call'];
  act: (action: string, input?: Record<string, unknown>) => Promise<string>;
  /** Starts the walk with one program that stays open and gets the other commands as lines. Returns all it printed. */
  /** Everything about its walks that Appwalk keeps in the home folder, as one text. */
  keptFiles: () => string;
  typeHere: (lines: Array<[command: string, rest?: string]>) => Promise<string>;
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

/** A shop that sends a code to the user and has no password. It greets whoever is signed in. */
function shopWithCode(request: IncomingMessage, response: ServerResponse): void {
  if (request.url === '/shop/code') {
    let form = '';
    request.on('data', (chunk) => (form += chunk));
    request.on('end', () => {
      const cookie = form.includes('code=4711') ? { 'set-cookie': 'shop=buyer; Path=/shop' } : undefined;
      response.writeHead(303, { location: '/shop', ...cookie }).end();
    });
    return;
  }
  const signedIn = request.headers.cookie?.includes('shop=buyer');
  response.setHeader('content-type', 'text/html');
  response.end(
    `<main><h1>Shop</h1>${signedIn ? '<p role="status">Hello, Buyer</p>' : '<form method="post" action="/shop/code"><label>Code <input name="code"></label><button>Go</button></form>'}</main>`,
  );
}

/** Runs the commands with a home and a working folder of their own, so nothing is shared between tests. */
async function withChat(use: (chat: Chat) => Promise<void>, variables: NodeJS.ProcessEnv = {}): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'appwalk-chat-'));
  const writes: string[] = [];
  const fromOtherSite: string[] = [];
  const app = createServer((request, response) => {
    if (request.url?.startsWith('/account')) return accountPages(request, response);
    if (request.url?.startsWith('/shop')) return shopWithCode(request, response);
    if (request.method === 'POST') writes.push(request.url ?? '');
    if (request.headers.host?.startsWith('localhost')) fromOtherSite.push(request.url ?? '');
    response.setHeader('content-type', 'text/html');
    if (request.url === '/unreachable') return response.writeHead(503).end('upstream connect error');
    // Counts its visitors on its own address, and shows the size whether that is sent or not.
    if (request.url === '/lamp') {
      return response.end(`<main><h1>Lamp</h1><button>Size</button><p role="status"></p><script>
        document.querySelector('button').onclick = () => {
          fetch('/visits', { method: 'POST' }).catch(() => {});
          document.querySelector('p').textContent = '40 cm';
        };
      </script></main>`);
    }
    response.end(
      request.url === '/order'
        ? '<main><h1>Order 1</h1><p role="status">Paid</p></main>'
        : '<main><h1>Orders</h1><a href="/order">Open order</a><form method="post" action="/cart"><button>Add</button></form></main>' +
            `<script src="http://localhost:${request.socket.localPort}/statistics.js"></script>`,
    );
  });
  await new Promise<void>((listening) => app.listen(0, '127.0.0.1', listening));
  const site = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const walks: string[] = [];
  const call: Chat['call'] = (...command) =>
    new Promise((done) => {
      const env = { ...process.env, HOME: home, USERPROFILE: home, ...variables };
      execFile(process.execPath, ['--import', TSX, CLI, 'chat', ...command], { cwd: home, env }, (error, stdout) =>
        done({ text: stdout, failed: error !== null }),
      );
    });
  const run: Chat['run'] = async (command, ...rest) => {
    if (command !== 'prepare') return call(command!, ...walks.slice(-1), ...rest);
    const answer = await call(command, ...rest);
    walks.push(/called (walk-\w+)/.exec(answer.text)![1]!);
    return answer;
  };
  const act: Chat['act'] = async (action, input = {}) => (await run('act', action, JSON.stringify(input))).text;
  const typeHere: Chat['typeHere'] = (lines) =>
    new Promise((done) => {
      const env = { ...process.env, HOME: home, USERPROFILE: home, ...variables };
      const program = spawn(process.execPath, ['--import', TSX, CLI, 'chat', 'start', walks.at(-1)!, 'here'], {
        cwd: home,
        env,
      });
      let printed = '';
      program.stdout.on('data', (chunk) => (printed += chunk));
      program.on('exit', () => done(printed));
      for (const [command, rest = ''] of lines) program.stdin.write(`${command} ${walks.at(-1)} ${rest}\n`);
    });
  const keptFiles: Chat['keptFiles'] = () =>
    readdirSync(join(home, '.appwalk'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
      .join('\n');
  try {
    await use({ site, writes, fromOtherSite, call, run, act, keptFiles, typeHere });
  } finally {
    await Promise.all(walks.map((walk) => call('stop', walk)));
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
    await withChat(async ({ site, call, run, act }) => {
      assert.match((await run('start')).text, /Nothing is prepared/);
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
      assert.match(text, /give them the original report\.html/i);
      assert.match(text, /Tests to offer: 1 Playwright test\(s\)/);
      assert.ok(existsSync(join(dirname(report), 'working.spec.ts')));
      assert.equal((await run('look')).text, text, 'the result stays after the walk has ended');

      const checked = await call('check', dirname(report));
      assert.match(
        checked.text,
        /This check is called walk-\w+[\s\S]*## Still works\n<page_content>\n- Open an order\n/,
      );
      assert.ok(existsSync(/^Result as a page: (.*)$/m.exec(checked.text)![1]!));
      const refused = await call('check', dirname(report), '{"runs":[]}');
      assert.ok(refused.failed && refused.text.includes('"runs" cannot be set for a check'));
    });
  });

  test('a key in the address is left out of what the walk shows, and its tests have it in a file of their own', async () => {
    await withChat(async ({ site, run, act }) => {
      const key = 'kolo-7f3a91bc';
      await run('prepare', JSON.stringify({ url: `${site}/?access=${key}`, runs: [{ persona: 'noah' }] }));
      assert.doesNotMatch((await run('start')).text, new RegExp(key));
      assert.doesNotMatch(await act('click', openOrder), new RegExp(key));
      await act('verifyExpectation', paid);
      await act('flowComplete', asExpected);
      const { text } = await run('finish');
      const folder = dirname(/^Report: (.*)$/m.exec(text)![1]!);
      const withKey = readdirSync(folder).filter(
        (name) => name.includes('.') && readFileSync(join(folder, name), 'latin1').includes(key),
      );
      assert.deepEqual(withKey, ['.secrets.json']);
      assert.doesNotMatch(text, new RegExp(key));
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
      assert.match(await act('click', openOrder), /Not ended yet: [^\n]*not recorded/, 'no actions are left');
      assert.match(await act('flowComplete', problem), /the next one starts[\s\S]*Orders on a phone[\s\S]*Open order/);

      const again = await run('finish');
      assert.equal(again.failed, true);
      assert.match(again.text, /that one has already ended/);

      await act('click', openOrder);
      assert.match((await run('finish')).text, /Not ended yet: [^\n]*not recorded/);
      const { text } = await run('stop');
      assert.match(
        text,
        /to check by hand\n<page_content>\n1\. The order has no way back\.\n\s+Found by: Noah, the Newcomer/,
      );
      assert.match(text, /start at http:\S+\n\s+1\) Click role=link\[name="Open order"\]/);
      assert.match(text, /Mia, the Mobile Baseline\n\s+- 1 step\(s\) whose result was not recorded/);
      assert.match(text, /stopped before the end/);
    });
  });

  test('a late result and a late finish for one persona do not end the next one', async () => {
    await withChat(async ({ site, run, act }) => {
      const runs = [{ persona: 'noah' }, { persona: 'mia', scope: 'Orders on a phone' }, { persona: 'audrey' }];
      await run('prepare', JSON.stringify({ url: `${site}/`, runs }));
      await run('start');
      await act('setViewportSize', { width: 390, height: 844 });
      assert.match((await run('finish')).text, /Not ended yet/);
      assert.match((await run('finish')).text, /the next one starts[\s\S]*Orders on a phone/);

      const late = { title: 'Phone size', summary: 'Changed the size only.', outcome: 'not_tested' };
      assert.match(await act('flowComplete', late), /Nothing was recorded or ended/);
      assert.equal((await run('finish')).failed, true);

      await act('click', openOrder);
      await act('verifyExpectation', paid);
      await act('flowComplete', asExpected);
      const { text } = await run('stop');
      assert.match(text, /Mia, the Mobile Baseline\n\s+- Open an order/);
      assert.doesNotMatch(text, /Phone size/);
    });
  });

  test('a walk to an application that does not open says so, and has no problem and no report', async () => {
    await withChat(async ({ site, run }) => {
      await run('prepare', JSON.stringify({ url: `${site}/unreachable`, runs: [{ persona: 'noah' }] }));
      const { text, failed } = await run('start');
      assert.equal(failed, true);
      assert.match(text, /could not be opened, so nothing was tested and there is no report\.[\s\S]*HTTP 503/);
      assert.doesNotMatch(text, /Confirmed problems|report\.html/);
      assert.equal((await run('look')).text, text);
    });
  });

  test('a persona that stands for people who do not see the page gets no pictures', async () => {
    await withChat(async ({ site, run }) => {
      await run('prepare', JSON.stringify({ url: `${site}/`, runs: [{ persona: 'sam' }], screenshots: true }));
      const { text } = await run('start');
      assert.match(text, /has it read aloud[\s\S]*Open order/);
      assert.doesNotMatch(text, /Picture of the page/);
    });
  });

  test('two chats on one computer have a walk each', async () => {
    await withChat(async ({ site, call }) => {
      const prepare = async (persona: string, ...walk: string[]) => {
        const settings = JSON.stringify({ url: `${site}/`, runs: [{ persona }] });
        const { text } = await call('prepare', ...walk, settings);
        return /called (walk-\w+)/.exec(text)![1]!;
      };
      const [mine, theirs] = [await prepare('noah'), await prepare('max')];
      assert.equal(await prepare('kai', mine), mine, 'a setup can be changed under its name');
      const started = await Promise.all([call('start', mine), call('start', theirs)]);
      assert.match(started[0].text, /using only the keyboard/, 'Kai');
      assert.doesNotMatch(started[1].text, /using only the keyboard/, 'Max');

      const unnamed = await call('stop');
      assert.equal(unnamed.failed, true, 'no walk is picked for a chat that names none');
      assert.match(unnamed.text, new RegExp(`Say which walk[\\s\\S]*${theirs}: ${site}/`));

      assert.match((await call('stop', mine)).text, /stopped before the end/);
      assert.match((await call('act', theirs, 'click', JSON.stringify(openOrder))).text, /Order 1/);
      await call('stop', theirs);
    });
  });

  test('one program can take all commands and ends together with the walk', async () => {
    await withChat(async ({ site, run, typeHere }) => {
      await run('prepare', JSON.stringify({ url: `${site}/`, runs: [{ persona: 'noah' }] }));
      const printed = await typeHere([
        ['act', `click ${JSON.stringify(openOrder)}`],
        // With the quotes a shell would need, as the guide writes it.
        ['act', `verifyExpectation '${JSON.stringify(paid)}'`],
        ['act', `flowComplete ${JSON.stringify(asExpected)}`],
        ['finish'],
      ]);
      assert.match(printed, /Order 1[\s\S]*Expectation 1: met[\s\S]*Open an order: works, and worked again/);
    });
  });

  test('a signed-in walk tries changed server responses that the assistant proposes', async () => {
    await withChat(async ({ site, run, act, keptFiles }) => {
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

      const again = await run('start');
      assert.equal(again.failed, true, 'a finished walk no longer has the login');
      assert.match(again.text, /removed the login[\s\S]*`prepare walk-/);
      assert.match(again.text, /^This walk has finished/);
      assert.ok(!keptFiles().includes(PASSWORD));

      await run('prepare', JSON.stringify(settings));
      await run('start');
      await run('stop');
      assert.match((await run('start')).text, /Your account/, 'a stopped one still has it');
    });
  });

  test('the assistant signs in by hand once, and every persona, the replay and the tests use the session', async () => {
    await withChat(async ({ site, run, act }) => {
      const settings = {
        url: `${site}/shop`,
        auth: { signIn: true },
        runs: [{ persona: 'rosa' }, { persona: 'noah' }],
      };
      const prepared = await run('prepare', JSON.stringify(settings));
      assert.match(prepared.text, /Signs in as: the account you sign in to with the user/);
      assert.match((await run('start')).text, /sign in to the application[\s\S]*- signedIn: [\s\S]*textbox "Code"/);
      assert.match(await act('verifyExpectation', paid), /Not an action for signing in/);
      const greeting = { locator: 'text="Hello, Buyer"' };
      assert.match(await act('signedIn', greeting), /A new browser with this session does not show it/);
      await act('fill', { locator: 'role=textbox[name="Code"]', value: '4711' });
      assert.match(await act('click', { locator: 'role=button[name="Go"]' }), /Hello, Buyer/);
      const everyone = { locator: 'role=heading[name="Shop"]' };
      assert.match(await act('signedIn', everyone), /A visitor who is not signed in sees this too/);

      assert.match(
        await act('signedIn', greeting),
        /You explore a web application[\s\S]*returning, established user[\s\S]*Hello, Buyer/,
      );
      await act('verifyExpectation', { ...paid, value: 'Hello, Buyer' });
      await act('flowComplete', { ...asExpected, title: 'Be greeted' });
      assert.match((await run('finish')).text, /The persona before has ended[\s\S]*Hello, Buyer/);
      await act('scroll');
      assert.match((await run('finish')).text, /flow/, 'asks for the flow that was begun');
      const { text } = await run('finish');
      assert.match(text, /Be greeted: works, and worked again/);
      const folder = dirname(/^Report: (.*)$/m.exec(text)![1]!);
      assert.match(readFileSync(join(folder, '.storage-state.default.json'), 'utf8'), /"shop"/);

      assert.match((await run('start')).text, /textbox "Code"/, 'a finished walk no longer has the session');
      await act('fill', { locator: 'role=textbox[name="Code"]', value: '4711' });
      await act('click', { locator: 'role=button[name="Go"]' });
      await act('signedIn', greeting);
      await run('stop');
      assert.match((await run('start')).text, /You explore a web application/, 'a stopped one still has it');
    });
  });

  test('pages load only from the application when the setup says so, and what they found is still confirmed', async () => {
    await withChat(async ({ site, fromOtherSite, run, act }) => {
      const settings = { url: `${site}/`, runs: [{ persona: 'noah' }], safety: { loadOnlyFrom: [] } };
      await run('prepare', JSON.stringify(settings));
      assert.match((await run('start')).text, /Left out, [^\n]*\n<page_content>\nhttp:\/\/localhost:\d+ \(script\)/);
      await act('click', openOrder);
      await act('verifyExpectation', paid);
      await act('flowComplete', asExpected);
      const { text } = await run('finish');
      assert.match(text, /Open an order: works, and worked again/);
      assert.match(
        text,
        /without what they load from other sites[^]*<page_content>\nhttp:\/\/localhost:\d+ \(script\)/,
      );
      const report = /^Report: (.*)$/m.exec(text)![1]!;
      assert.match(readFileSync(report, 'utf8'), /Pages were shown without what they load from 1 other site/);
      assert.deepEqual(fromOtherSite, []);
    });
  });

  test('statistics on the own address stay unsent, and count until the user says that nothing depends on them', async () => {
    await withChat(async ({ site, writes, run, act }) => {
      const walk = async (safety?: Record<string, unknown>) => {
        await run('prepare', JSON.stringify({ url: `${site}/lamp`, runs: [{ persona: 'noah' }], safety }));
        await run('start');
        const clicked = await act('click', { locator: 'role=button[name="Size"]' });
        await act('verifyExpectation', { ...paid, value: '40 cm' });
        await act('flowComplete', asExpected);
        const { text } = await run('finish');
        return { clicked, text, report: readFileSync(/^Report: (.*)$/m.exec(text)![1]!, 'utf8') };
      };
      const counted = await walk();
      assert.ok(counted.clicked.includes(`would have sent to the application:\n<page_content>\nPOST ${site}/visits\n`));
      assert.ok(counted.text.includes(`the same result when repeated, but Appwalk did not send POST ${site}/visits`));
      assert.match(counted.text, /offer to walk again with the address in `safety\.allow`, on a test copy/);
      assert.match(counted.text, /offer to walk again with it in `safety\.ignoreBlocked`/);
      assert.match(counted.report, /What was not sent[^]*POST http[^<]*\/visits/);
      assert.match(counted.report, /let this address through on a test copy[^]*<code>safety\.allow<\/code>/);
      assert.match(counted.report, /1 flow repeated with requests that were not sent/);

      const ignored = await walk({ ignoreBlocked: [`${site}/visits`] });
      assert.doesNotMatch(ignored.clicked, /safety policy/);
      assert.match(ignored.text, /works, and worked again/);
      assert.match(ignored.text, /Tests to offer: 1/);
      assert.deepEqual(writes, []);
    });
  });

  test('a flow that ended without a result names what the safety settings stopped in it', async () => {
    await withChat(async ({ site, run, act }) => {
      await run('prepare', JSON.stringify({ url: `${site}/lamp`, runs: [{ persona: 'noah' }] }));
      await run('start');
      await act('click', { locator: 'role=button[name="Size"]' });
      await act('flowComplete', { ...asExpected, outcome: 'not_tested' });
      const { text } = await run('finish');
      const report = readFileSync(/^Report: (.*)$/m.exec(text)![1]!, 'utf8');
      assert.match(
        report,
        /so there was nothing to confirm\.<\/p><p>The safety policy stopped a request on the way[^]*POST http[^<]*\/visits[^]*<code>safety\.allow<\/code>/,
      );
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

  test(
    'a computer without a browser gets the command for the right one instead of a setup',
    { skip: process.platform !== 'linux' && 'pretends to be a Mac, which a real one with Chrome would not notice' },
    async () => {
      const asMac = "data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})";
      const variables = {
        NODE_OPTIONS: `--import=${asMac}`,
        // What runs the TypeScript sources is a program for the real system.
        ESBUILD_BINARY_PATH: resolve(`node_modules/@esbuild/linux-${process.arch}/bin/esbuild`),
        PATH: '/nowhere',
        PLAYWRIGHT_BROWSERS_PATH: '/nowhere',
      };
      await withChat(async ({ site, call }) => {
        const settings = { url: `${site}/`, runs: [{ persona: 'noah' }] };
        const { text, failed } = await call('prepare', JSON.stringify(settings));
        assert.equal(failed, true);
        const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
        const command = `npx -p @kubstack/appwalk@${version} -- playwright install chromium`;
        assert.ok(text.startsWith('No browser was found') && text.includes(`\`${command}\``), text);
        assert.match((await call('start')).text, /Nothing is prepared/);
      }, variables);
    },
  );

  test('a site the network forbids gets the steps to allow it instead of a setup', async () => {
    const proxy = createServer();
    let status = 403;
    proxy.on('connect', (_request, socket) => socket.end(`HTTP/1.1 ${status} Answer\r\n\r\n`));
    await new Promise<void>((listening) => proxy.listen(0, '127.0.0.1', listening));
    const HTTPS_PROXY = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    try {
      await withChat(
        async ({ call, run }) => {
          for (const url of ['https://shop.test', 'http://shop.test']) {
            const { text, failed } = await call('prepare', JSON.stringify({ url }));
            assert.equal(failed, true);
            assert.match(
              text,
              /does not allow shop\.test[\s\S]*Settings > Capabilities[\s\S]*and test https?:\/\/shop\.test"/,
            );
            assert.doesNotMatch(text, /called walk-|Not ready yet|Address/);
          }

          // The proxy cannot reach the site: that shows only when it is opened, and may be the fault of either.
          status = 502;
          await run('prepare', JSON.stringify({ url: 'https://shop.test', runs: [{ persona: 'noah' }] }));
          const { text, failed } = await run('start');
          assert.equal(failed, true);
          assert.match(text, /did not open\.[\s\S]*may be the site or the network[\s\S]*Settings > Capabilities/);
        },
        { HTTPS_PROXY, https_proxy: HTTPS_PROXY, NO_PROXY: '', no_proxy: '' },
      );
    } finally {
      proxy.close();
    }
  });
});
