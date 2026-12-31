import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel } from '../scripted-model.js';
import { call } from './problem-report.js';

// A scenario repeats a confirmed flow with one response of the server changed. It has to start where the replay of that
// flow did: signed in, on the same page, under the same safety rules, and with the tabs the flow opens.

/** A shop that knows its sessions itself, so that signing out ends one for every browser that holds it. */
function shop(): Server {
  const sessions = new Set<string>();
  let signIns = 0;
  return createServer((req, res) => {
    const session = /session=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    const signedIn = session !== undefined && sessions.has(session);
    res.setHeader('content-type', 'text/html');
    if (req.url === '/session') {
      signIns += 1;
      sessions.add(`s${signIns}`);
      res.setHeader('set-cookie', `session=s${signIns}; Path=/`);
      return res.end();
    }
    if (req.url === '/logout') {
      if (session) sessions.delete(session);
      return res.end();
    }
    if (req.url === '/api/order') {
      res.statusCode = signedIn ? 200 : 401;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(signedIn ? { item: 'Lamp', status: 'Paid' } : { error: 'signed out' }));
    }
    if (!signedIn) {
      return res.end(`<main><h1>Sign in</h1><form><label>E-mail <input type="email"></label>
        <label>Password <input type="password"></label><button>Sign in</button></form></main><script>
        document.querySelector('form').onsubmit = async (event) => {
          event.preventDefault();
          await fetch('/session', { method: 'POST' });
          location.href = '/';
        };</script>`);
    }
    res.end(`<main><h1>Your account</h1><button id="show">Show order</button><button id="out">Sign out</button>
      <p role="status"></p></main><script>
      const show = async () => {
        const order = await (await fetch('/api/order')).json();
        document.querySelector('p').textContent = order.item + ': ' + order.status;
      };
      document.querySelector('#show').onclick = show;
      document.querySelector('#out').onclick = async () => {
        await fetch('/logout', { method: 'POST' });
        document.querySelector('main').innerHTML = '<h1>Signed out</h1>';
      };
      if (location.pathname === '/order') show();
    </script>`);
  });
}

const lamp = { expectationIndex: 1, assertion: 'containsText', locator: 'role=status', value: 'Lamp' };
const complete = (title: string) => call('flowComplete', { outcome: 'as_expected', title, summary: title });
const showOrder = call('click', { locator: 'role=button[name="Show order"]' });

const proposal = (origin: string, name: string, status: string) => ({
  type: 'text' as const,
  text: JSON.stringify({
    variants: [
      {
        name,
        sourceMethod: 'GET',
        sourceUrl: `${origin}/api/order`,
        sourceOccurrence: 1,
        patches: [{ path: '$.status', value: status }],
        expectation: { assertion: 'containsText', locator: 'role=status', value: status },
        reason: 'Another status',
      },
    ],
    reason: '',
  }),
});

test('a scenario starts like the replay of its flow, also after a flow that signed out', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-scenarios-'));
  const app = shop();
  const origin = `http://127.0.0.1:${await listen(app)}`;
  const model = scriptedModel([
    ...[showOrder, call('verifyExpectation', lamp), complete('See the order')],
    call('click', { locator: 'role=button[name="Sign out"]' }),
    call('verifyExpectation', { ...lamp, locator: 'role=heading', value: 'Signed out' }),
    complete('Sign out'),
    ...[call('navigate', { url: `${origin}/order` }), call('openTab', {}), call('verifyExpectation', lamp)],
    complete('See the order in two tabs'),
    proposal(origin, 'Cancelled order', 'Cancelled'),
    proposal(origin, 'Returned order', 'Returned'),
  ]);
  try {
    const output = join(directory, 'out');
    const login = ['--email', 'buyer@shop.test', '--password', 'made-up-word', '--allow-destructive'];
    const { code, log } = await runCli(
      ['run', `${origin}/`, ...login, '--provider', 'anthropic', '--model', 'test-model', '--output', output].concat([
        ...['--max-steps', '7', '--response-variant-max', '1'],
      ]),
      { cwd: directory, modelPort: await listen(model) },
    );
    assert.equal(code, 0, log);
    const execution = join(output, readdirSync(output)[0]!);
    const report = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8'));
    const audits = report.runs[0].responseVariants as Array<{ scenarios: Array<{ status: string; reason?: string }> }>;
    assert.deepEqual(
      audits.map(({ scenarios }) => scenarios.map(({ status, reason }) => reason ?? status)),
      [['confirmed'], [], ['confirmed']],
    );

    const steps = readFileSync(join(execution, 'evidence.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { flowIndex: number; origin?: string; result: { snapshot: string } });
    const lastOf = (flowIndex: number) =>
      steps.findLast((step) => step.origin === 'derived' && step.flowIndex === flowIndex)!.result.snapshot;
    assert.match(lastOf(0), /Lamp: Cancelled/);
    assert.match(lastOf(2), /Lamp: Returned/, 'the changed response reaches the new tab too');

    const tests = readFileSync(join(execution, 'discovered.spec.ts'), 'utf8');
    assert.match(tests, /test\('See the order — Cancelled order'/);
    assert.match(tests, /test\('See the order in two tabs — Returned order'/);
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
