import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// An application behind a key in its address. Every test starts with an empty browser, so the second flow of a run is
// the one that shows whether its test gets in too.

const KEY = 'kolo-7f3a91bc';

const OPENS_DETAIL: ScriptedStep[] = [
  { type: 'tool_use', name: 'click', input: { locator: 'role=button[name="Detail"]' } },
  {
    type: 'tool_use',
    name: 'verifyExpectation',
    input: { expectationIndex: 1, assertion: 'visible', locator: 'text=Blue bicycle' },
  },
  {
    type: 'tool_use',
    name: 'flowComplete',
    input: { outcome: 'as_expected', title: 'Open the detail', summary: 'Opened the detail.' },
  },
];

/** `redirects`: the application takes the key out of the address once it let the visitor in. */
function application(parameter: string, redirects: boolean) {
  return createServer((req, res) => {
    const given = new URL(req.url!, 'http://app').searchParams.get(parameter) === KEY;
    res.setHeader('content-type', 'text/html');
    if (given && redirects) {
      res.writeHead(302, { location: '/', 'set-cookie': 'pass=1; Path=/; HttpOnly' }).end();
    } else if (given || req.headers.cookie?.includes('pass=1')) {
      res.end(
        '<h1>Bicycles</h1><button onclick="detail.textContent=\'Blue bicycle\'">Detail</button><p id="detail"></p>',
      );
    } else res.writeHead(401).end('<h1>A key is needed</h1>');
  });
}

function runSuite(directory: string, env: NodeJS.ProcessEnv = {}): Promise<{ passed: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      join(process.cwd(), 'node_modules/.bin/playwright'),
      ['test', 'discovered.spec.ts', '--reporter=line', '--workers=1', '--timeout=8000'],
      { cwd: directory, env: { ...process.env, ...env } },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => resolve({ passed: code === 0 && output.includes('2 passed'), output }));
  });
}

const filesWithKey = (directory: string) =>
  readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter(
    (name) => statSync(join(directory, name)).isFile() && readFileSync(join(directory, name), 'latin1').includes(KEY),
  );

// `token` is a secret in every address, `access` only in the one the user gave.
for (const { parameter, redirects } of [
  { parameter: 'access', redirects: true },
  { parameter: 'token', redirects: false },
]) {
  test(`every test gets in with the key in ?${parameter}=, which ${redirects ? 'leaves' : 'stays in'} the address`, async () => {
    // Inside the repository, where the suite finds Playwright.
    const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-key-'));
    const app = application(parameter, redirects);
    const model = scriptedModel([...OPENS_DETAIL, ...OPENS_DETAIL, { type: 'text', text: 'done' }]);
    const [appPort, modelPort] = [await listen(app), await listen(model)];
    try {
      const url = `http://127.0.0.1:${appPort}/?${parameter}=${KEY}`;
      const output = join(directory, 'out');
      const { log } = await runCli(
        ['run', url, '--provider', 'anthropic', '--model', 'test-model', '--max-steps', '4', '--output', output],
        { cwd: directory, modelPort },
      );
      const execution = join(output, readdirSync(output)[0]!);
      assert.ok(!log.includes(KEY), log);
      assert.deepEqual(filesWithKey(execution), ['.secrets.json']);
      const ran = await runSuite(execution);
      assert.ok(ran.passed, ran.output);

      const generated = join(directory, 'generated');
      const again = await runCli(['generate', execution, '--output', generated], { cwd: directory, modelPort });
      const variable = `APPWALK_ADDRESS_${parameter.toUpperCase()}`;
      assert.match(again.log, new RegExp(variable));
      const suite = join(generated, readdirSync(generated)[0]!);
      assert.deepEqual(filesWithKey(suite), []);
      const fromEnvironment = await runSuite(suite, { [variable]: KEY });
      assert.ok(fromEnvironment.passed, fromEnvironment.output);

      const config = join(directory, 'appwalk.yaml');
      writeFileSync(config, `version: 1\nurl: ${url}\n`);
      const whole = join(directory, 'whole');
      await runCli(['generate', execution, '--config', config, '--output', whole], { cwd: directory, modelPort });
      assert.deepEqual(filesWithKey(join(whole, readdirSync(whole)[0]!)), ['.secrets.json']);
    } finally {
      for (const server of [app, model]) {
        server.closeAllConnections();
        server.close();
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
