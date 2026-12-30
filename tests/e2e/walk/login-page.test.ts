import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// A Czech shop: nothing on its start page says "log in", and a form for a newsletter asks for an e-mail address.

const PASSWORD = 'tajne-heslo-1';
const ACCOUNTS: Record<string, { email: string; page: string; name: string }> = {
  customer: { email: 'jana@shop.test', page: '/ucet', name: 'Jana' },
  admin: { email: 'petr@shop.test', page: '/sprava', name: 'Petr' },
};

/** The login is sent by a script, which takes the form away before the server has answered. */
const loginPage = (path: string) => `<main><h1>Přihlášení</h1><form>
  <label>E-mail <input type="email"></label><label>Heslo <input type="password"></label><button>Přihlásit</button>
</form></main><script>
  document.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    const [email, password] = [...document.querySelectorAll('input')].map((input) => input.value);
    document.querySelector('main').textContent = 'Chvilku strpení…';
    fetch('${path}', { method: 'POST', body: JSON.stringify({ email, password }) })
      .then(() => { document.querySelector('main').textContent = 'Vítejte'; });
  });
</script>`;

function shop(posts: string[]): Server {
  return createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const path = request.url!;
      if (request.method === 'POST') {
        posts.push(path);
        const account = Object.values(ACCOUNTS).find(({ page }) => page === path);
        const accepted = account && body === JSON.stringify({ email: account.email, password: PASSWORD });
        setTimeout(() => {
          if (accepted) response.setHeader('set-cookie', `user=${account.name}; Path=/`);
          response.end();
        }, 700);
        return;
      }
      const user = /user=(\w+)/.exec(request.headers.cookie ?? '')?.[1];
      response.setHeader('content-type', 'text/html; charset=utf-8');
      const isLogin = Object.values(ACCOUNTS).some(({ page }) => page === path);
      response.end(
        isLogin
          ? loginPage(path)
          : `<header>${user ? `Zákazník ${user}` : '<a href="/ucet">Přihlásit se</a>'}</header><h1>Nová kola</h1>
             <button onclick="document.querySelector('p').textContent = 'Kolo 18 990 Kč'">Ukázat cenu</button><p></p>
             <form method="post" action="/novinky"><input type="email" name="e"><button>Odebírat</button></form>`,
      );
    });
  });
}

const flow = (visitor: string): ScriptedStep[] => [
  { type: 'tool_use', name: 'click', input: { locator: 'role=button[name="Ukázat cenu"]' } },
  {
    type: 'tool_use',
    name: 'verifyExpectation',
    input: { expectationIndex: 1, assertion: 'visible', locator: `text=${visitor}` },
  },
  { type: 'tool_use', name: 'flowComplete', input: { outcome: 'as_expected', title: visitor, summary: visitor } },
];

async function runSuite(directory: string): Promise<{ status: number | null; output: string }> {
  const child = spawn(
    join(process.cwd(), 'node_modules', '.bin', 'playwright'),
    ['test', '--workers=1', '--reporter=line'],
    { cwd: directory },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  return { status, output };
}

test('every account signs in on its own login page, and every persona starts at the address of the run', async () => {
  const posts: string[] = [];
  const app = shop(posts);
  const model = scriptedModel([
    ...flow('Zákazník Jana'),
    ...flow('Zákazník Jana'),
    ...flow('Zákazník Petr'),
    ...flow('Zákazník Petr'),
    ...flow('Přihlásit se'),
    ...flow('Přihlásit se'),
  ]);
  const origin = `http://127.0.0.1:${await listen(app)}`;
  // Below the repository so `playwright/test` resolves as it does for a user with a local install.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-login-page-'));
  try {
    writeFileSync(
      join(directory, 'appwalk.yml'),
      JSON.stringify({
        version: 1,
        url: `${origin}/kola`,
        provider: 'anthropic',
        model: 'test-model',
        maxSteps: 4,
        auth: { email: ACCOUNTS.customer!.email, password: PASSWORD, loginUrl: `${origin}/ucet` },
        accounts: { admin: { email: ACCOUNTS.admin!.email, password: PASSWORD, loginUrl: `${origin}/sprava` } },
        runs: [{ name: 'customer' }, { name: 'admin', account: 'admin' }, { name: 'visitor', account: 'nobody' }],
      }),
    );
    const { code, log } = await runCli(['run', '--config', 'appwalk.yml', '--output', 'out'], {
      cwd: directory,
      modelPort: await listen(model),
    });
    assert.equal(code, 0, log);
    assert.match(log, /tests generated\s+6/);
    assert.equal(posts.includes('/novinky'), false, 'the e-mail address went to the newsletter');

    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { flows } = JSON.parse(readFileSync(join(execution, 'discovery.json'), 'utf8')) as {
      flows: Array<{ startUrl: string }>;
    };
    assert.deepEqual([...new Set(flows.map(({ startUrl }) => startUrl))], [`${origin}/kola`]);

    assert.ok(existsSync(join(execution, 'auth.ts')));
    const suite = await runSuite(execution);
    assert.equal(suite.status, 0, suite.output);
    assert.match(suite.output, /6 passed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    app.close();
    model.close();
  }
});
