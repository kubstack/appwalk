import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyConfig, parseArgs } from '../../../src/cli/args.js';
import { exploreRuns } from '../../../src/execution/orchestrate.js';
import { Redactor } from '../../../src/security/redaction.js';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

// The real command with a supplied session. The application prints what it finds in its storage to the console,
// the way a careless page does; the session must not reach the evidence or the terminal.

const TOKEN = 'live-session-token-0123456789';

test('a value from the supplied storage state is blanked wherever the application prints it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-session-redaction-'));
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<main><h1>Shop</h1></main><script>console.log('restored ' + localStorage.getItem('auth'));</script>`);
  });
  const model = scriptedModel([
    { type: 'tool_use', name: 'reload', input: {} },
    { type: 'text', text: 'done' },
  ]);
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    const statePath = join(directory, 'state.json');
    writeFileSync(
      statePath,
      JSON.stringify({
        cookies: [],
        origins: [{ origin: `http://127.0.0.1:${appPort}`, localStorage: [{ name: 'auth', value: TOKEN }] }],
      }),
    );
    const output = join(directory, 'out');
    const { log } = await runCli(
      [
        'explore',
        `http://127.0.0.1:${appPort}/`,
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        output,
        '--max-steps',
        '2',
        '--storage-state',
        statePath,
        '--debug',
      ],
      { cwd: directory, modelPort },
    );
    assert.ok(existsSync(output), log);
    const [execution] = readdirSync(output);
    const evidence = readFileSync(join(output, execution!, 'evidence.jsonl'), 'utf8');
    assert.match(evidence, /restored/, 'the page should have logged to the console, or this proves nothing');
    assert.doesNotMatch(evidence, new RegExp(TOKEN));
    assert.doesNotMatch(log, new RegExp(TOKEN));
  } finally {
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the redactor a caller hands to exploreRuns learns the session, so the terminal log knows it too', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-session-shared-'));
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>Shop</h1></main>');
  });
  const model = scriptedModel([{ type: 'text', text: 'done' }]);
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  const environment = { key: process.env.ANTHROPIC_API_KEY, base: process.env.ANTHROPIC_BASE_URL };
  try {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${modelPort}`;
    const statePath = join(directory, 'state.json');
    writeFileSync(
      statePath,
      JSON.stringify({
        cookies: [],
        origins: [{ origin: `http://127.0.0.1:${appPort}`, localStorage: [{ name: 'auth', value: TOKEN }] }],
      }),
    );
    const args = applyConfig(
      parseArgs([
        'explore',
        `http://127.0.0.1:${appPort}/`,
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        join(directory, 'out'),
        '--max-steps',
        '1',
        '--storage-state',
        statePath,
      ]),
    );
    const shared = new Redactor();
    assert.equal(shared.text(`seen ${TOKEN}`), `seen ${TOKEN}`, 'unknown before the run');
    await exploreRuns(args, 'execution-1', undefined, shared);
    assert.equal(shared.text(`seen ${TOKEN}`), 'seen [REDACTED]');
  } finally {
    process.env.ANTHROPIC_API_KEY = environment.key;
    if (environment.base === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = environment.base;
    if (environment.key === undefined) delete process.env.ANTHROPIC_API_KEY;
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
