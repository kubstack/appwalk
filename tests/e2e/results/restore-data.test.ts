import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

/** A shop that sells each thing once, numbers its orders and counts in the session what a visit bought. `/restore` puts
 * back the orders and their numbers, and ends the sessions unless it is told to keep them. */
function shopApplication(): { server: Server; restores: () => number } {
  let orders: string[] = [];
  const boughtIn = new Map<string, number>();
  let restores = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const page = (main: string) => res.setHeader('content-type', 'text/html').end(`<main>${main}</main>`);
      const goTo = (location: string, headers = {}) => res.writeHead(303, { location, ...headers }).end();
      if (req.url?.startsWith('/restore')) {
        restores += 1;
        orders = [];
        if (req.url !== '/restore?keep=sessions') boughtIn.clear();
        return res.end();
      }
      if (req.url === '/login' && req.method === 'POST') {
        const id = `session-${Math.random()}`;
        boughtIn.set(id, 0);
        return goTo('/', { 'set-cookie': `sid=${id}; Path=/` });
      }
      const session = /sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
      const bought = boughtIn.get(session);
      if (bought === undefined) {
        return page(
          '<h1>Welcome</h1><form method="post" action="/login"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button>Log in</button></form>',
        );
      }
      if (req.url === '/buy') {
        orders.push(new URLSearchParams(body).get('item')!);
        boughtIn.set(session, bought + 1);
        return goTo(`/orders/${100 + orders.length}`);
      }
      const ordered = /^\/orders\/(\d+)/.exec(req.url ?? '');
      if (ordered)
        return page(
          `<h1>You bought the ${orders[Number(ordered[1]) - 101]}</h1><p>Bought in this visit: ${bought}</p>`,
        );
      page(
        '<h1>Shop</h1>' +
          ['lamp', 'vase']
            .map((item) =>
              orders.includes(item)
                ? `<p>The ${item} is sold</p>`
                : `<form method="post" action="/buy"><input type="hidden" name="item" value="${item}"><button>Buy the ${item}</button></form>`,
            )
            .join(''),
      );
    });
  });
  return { server, restores: () => restores };
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const buy = (item: string): ScriptedStep[] => [
  call('click', { locator: `role=button[name="Buy the ${item}"]` }),
  call('verifyExpectation', {
    expectationIndex: 1,
    assertion: 'visible',
    locator: `role=heading[name="You bought the ${item}"]`,
  }),
  call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="Bought in this visit: 1"' }),
  call('flowComplete', { title: `Buy the ${item}`, summary: `Bought the ${item}`, outcome: 'as_expected' }),
];

interface Walk {
  log: string;
  flows: Array<{ replayConfirmed: boolean; replayFailure?: { reason: string } }>;
  execution: string;
}

/** Walks the shop, where the second flow buys the lamp again: it is there only when the data was restored. */
async function walk(
  restoreScript: (base: string) => string,
  check: (walk: Walk, shop: ReturnType<typeof shopApplication>) => void | Promise<void>,
): Promise<void> {
  // Below the repository, so that the generated tests find Playwright.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-restore-'));
  const shop = shopApplication();
  const base = `http://127.0.0.1:${await listen(shop.server)}`;
  const model = scriptedModel([...buy('lamp'), ...buy('lamp'), { type: 'text', text: 'done' }]);
  writeFileSync(join(directory, 'restore.mjs'), restoreScript(base));
  writeFileSync(
    join(directory, 'appwalk.yaml'),
    [
      'version: 1',
      `url: ${base}/`,
      'output: ./out',
      'provider: anthropic',
      'model: test-model',
      'maxSteps: 8',
      'restoreData: node restore.mjs',
      'auth: { email: a@shop.test, password: long-password }',
      'safety: { allowDestructive: true }',
    ].join('\n'),
  );
  try {
    const { log } = await runCli(['run', '--config', 'appwalk.yaml'], {
      cwd: directory,
      modelPort: await listen(model),
    });
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { runs } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')) as { runs: Walk[] };
    await check({ log, flows: runs[0]?.flows ?? [], execution }, shop);
  } finally {
    for (const server of [shop.server, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

function runTests(execution: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(
      join(process.cwd(), 'node_modules', '.bin', 'playwright'),
      ['test', 'discovered.spec.ts', '--workers=1', '--reporter=line'],
      { cwd: specFolder(execution) },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', () => resolve(output));
  });
}

function specFolder(execution: string): string {
  const spec = readdirSync(execution, { recursive: true }).find((file) => String(file).endsWith('discovered.spec.ts'));
  assert.ok(spec, 'the walk generated tests');
  return join(execution, String(spec), '..');
}

for (const [sessions, address] of [
  ['ended', '/restore'],
  ['kept', '/restore?keep=sessions'],
])
  test(`every flow, replay and generated test starts from the restored data in a session of its own, with the old ones ${sessions}`, async () => {
    await walk(
      (base) => `await fetch('${base}${address}');`,
      async ({ log, flows, execution }, shop) => {
        assert.deepEqual(
          flows.map(({ replayConfirmed }) => replayConfirmed),
          [true, true],
          log,
        );
        // The third time for the flow that the agent then did not begin.
        assert.equal(shop.restores(), 3 + 2, 'the flows and their replays');
        assert.match(log, /Restoring the data: node restore\.mjs/);
        assert.doesNotMatch(readFileSync(join(execution, 'discovery.json'), 'utf8'), /restore\.mjs/);
        for (const expected of [7, 9]) {
          assert.match(await runTests(execution), /2 passed/);
          assert.equal(shop.restores(), expected);
        }
      },
    );
  });

test('data that cannot be restored before a replay leaves the flow unconfirmed and says so', async () => {
  // Works for the two flows and fails from the first replay on.
  const script = (base: string) => `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const runs = existsSync('runs.txt') ? Number(readFileSync('runs.txt', 'utf8')) : 0;
writeFileSync('runs.txt', String(runs + 1));
if (runs >= 2) { console.error('the database is gone'); process.exit(1); }
await fetch('${base}/restore');`;
  await walk(script, ({ log, flows }) => {
    assert.equal(flows.length, 2, log);
    for (const { replayConfirmed, replayFailure } of flows) {
      assert.equal(replayConfirmed, false);
      assert.equal(replayFailure?.reason, 'The data could not be restored before the replay.');
    }
    assert.match(log, /the database is gone/);
  });
});

test('data that cannot be restored before the first flow stops the persona before it opens the application', async () => {
  await walk(
    () => `console.error('the database is gone'); process.exit(1);`,
    ({ log, flows }) => {
      assert.deepEqual(flows, []);
      assert.match(log, /The data could not be restored: the command ended with code 1\. the database is gone/);
    },
  );
});
