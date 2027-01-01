import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// Where an application keeps a login decides whether a flow can start from the stored state of the browser: a cookie is
// in it, `sessionStorage` and the variables of a script are not.

interface Application {
  keepsLoginIn: 'cookie' | 'sessionStorage' | 'variable';
  /** What leads to the form, on every page that a visitor sees. */
  signInLink: string;
  /** Shown to signed-in users too, as on a page that is the same for everyone. */
  alwaysOffersLogin?: boolean;
}

/** One page for every address: `/enter` asks for the login and leads to `/orders`. */
const pageOf = ({ keepsLoginIn, signInLink, alwaysOffersLogin }: Application) => `<!doctype html>
<html lang="en"><title>Orders</title><main></main><script>
  const main = document.querySelector('main');
  let variable = null;
  const login = {
    cookie: { get: () => /user=1/.test(document.cookie), set: () => { document.cookie = 'user=1; path=/'; } },
    sessionStorage: { get: () => sessionStorage.getItem('user'), set: () => sessionStorage.setItem('user', '1') },
    variable: { get: () => variable, set: () => { variable = '1'; } },
  }['${keepsLoginIn}'];
  const link = '<a href="/enter">${signInLink}</a>';
  function draw() {
    if (!login.get() && location.pathname === '/enter') {
      main.innerHTML = '<form><label>E-mail <input type="email"></label><label>Password <input type="password"></label><button>OK</button></form>';
      document.querySelector('form').onsubmit = async (event) => {
        event.preventDefault();
        await fetch('/session', { method: 'POST' });
        login.set();
        history.pushState(null, '', '/orders');
        draw();
      };
      return;
    }
    const open = ${Boolean(alwaysOffersLogin)} && location.pathname === '/';
    main.innerHTML = (open || !login.get() ? link : '<b>Jana</b>') + '<h1>Orders</h1>'
      + (open || login.get() ? '<button>Order 12</button><p role="status"></p>' : '');
    const button = document.querySelector('button');
    if (button) button.onclick = () => { document.querySelector('p').textContent = 'Paid'; };
  }
  draw();
</script></html>`;

const flow = (title: string): ScriptedStep[] => [
  { type: 'tool_use', name: 'click', input: { locator: 'role=button[name="Order 12"]' } },
  {
    type: 'tool_use',
    name: 'verifyExpectation',
    input: { expectationIndex: 1, assertion: 'containsText', locator: 'role=status', value: 'Paid' },
  },
  { type: 'tool_use', name: 'flowComplete', input: { outcome: 'as_expected', title, summary: title } },
];

function runSuite(directory: string): Promise<string> {
  const playwright = join(process.cwd(), 'node_modules', '.bin', 'playwright');
  const child = spawn(playwright, ['test', '--workers=1', '--reporter=line'], { cwd: directory });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return new Promise((resolve) => child.on('close', () => resolve(output)));
}

/** Explores two flows as a signed-in user, and runs the tests generated from them. */
async function explore(application: Application, start: string) {
  let signIns = 0;
  const app: Server = createServer((request, response) => {
    if (request.method === 'POST') signIns += 1;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(request.method === 'POST' ? '' : pageOf(application));
  });
  const model = scriptedModel([...flow('First'), ...flow('Second')]);
  const origin = `http://127.0.0.1:${await listen(app)}`;
  // Below the repository so `playwright/test` resolves as it does for a user with a local install.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-login-kept-'));
  try {
    const login = ['--email', 'jana@shop.test', '--password', 'made-up-word', '--login-url', `${origin}/enter`];
    const { code, log } = await runCli(
      ['run', `${origin}${start}`, ...login, '--provider', 'anthropic', '--model', 'test-model'].concat([
        '--max-steps',
        '4',
        '--output',
        directory,
      ]),
      { cwd: directory, modelPort: await listen(model) },
    );
    assert.equal(code, 0, log);
    const execution = join(
      directory,
      readdirSync(directory).find((name) => name.startsWith('20'))!,
    );
    const { flows } = JSON.parse(readFileSync(join(execution, 'discovery.json'), 'utf8')) as {
      flows: Array<{ startUrl: string; signIn: string }>;
    };
    const signInsOfRun = signIns;
    const suite = await runSuite(execution);
    return {
      log,
      suite,
      signIns: signInsOfRun,
      starts: flows.map(({ startUrl }) => new URL(startUrl).pathname),
      namedSignIns: new Set(flows.map(({ signIn }) => signIn)).size,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
    app.close();
    model.close();
  }
}

const cases: Array<{
  name: string;
  application: Application;
  start: string;
  starts: string;
  signIns: number;
  /** From how many sign-ins the two flows say they started. */
  namedSignIns: number;
}> = [
  {
    name: 'a login in a variable of the page: every flow starts where the login leads',
    application: { keepsLoginIn: 'variable', signInLink: 'Sign in' },
    start: '/',
    starts: '/orders',
    // One more than below, to find out that the start page of the run ends the login.
    signIns: 5,
    namedSignIns: 2,
  },
  {
    name: 'a login in sessionStorage, on a site whose language Appwalk does not know: every flow signs in',
    application: { keepsLoginIn: 'sessionStorage', signInLink: 'Přihlásit se' },
    start: '/',
    starts: '/',
    signIns: 4,
    namedSignIns: 2,
  },
  {
    name: 'a login in a cookie, and a start page that offers the login to everyone: one login is enough',
    application: { keepsLoginIn: 'cookie', signInLink: 'Sign in', alwaysOffersLogin: true },
    start: '/',
    starts: '/',
    signIns: 2,
    namedSignIns: 1,
  },
];

describe('flows after the first are signed in too', { concurrency: true }, () => {
  for (const { name, application, start, starts, signIns, namedSignIns } of cases) {
    test(name, async () => {
      const result = await explore(application, start);
      assert.match(result.log, /replay-confirmed\s+2/);
      assert.deepEqual(result.starts, [starts, starts]);
      assert.match(result.suite, /2 passed/);
      assert.equal(result.signIns, signIns, result.log);
      assert.equal(result.namedSignIns, namedSignIns);
    });
  }
});
