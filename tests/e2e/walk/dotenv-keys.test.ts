import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

// The real command, run in a folder that has a `.env`: the provider key in it is used, nothing else in it is.

test('the API key comes from the .env of the folder, and the key is sent to the shell-configured server', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-dotenv-e2e-'));
  const keysSeen: Array<string | string[] | undefined> = [];
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>Shop</h1></main>');
  });
  const model = scriptedModel([{ type: 'text', text: 'done' }], (headers) => keysSeen.push(headers.authorization));
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    writeFileSync(join(directory, '.env'), 'ANTHROPIC_API_KEY=sk-from-dotenv\nPLAYWRIGHT_BROWSERS_PATH=/nonexistent\n');
    const { log } = await runCli(
      [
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
      ],
      { cwd: directory, modelPort, env: { ANTHROPIC_API_KEY: undefined } },
    );
    assert.deepEqual([...new Set(keysSeen)], ['Bearer sk-from-dotenv']);
    assert.doesNotMatch(log, /sk-from-dotenv/);
  } finally {
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
