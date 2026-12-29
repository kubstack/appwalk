import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

// The real command. A password written into the target address would reach every log, report and generated test,
// so the address is refused before anything starts; and the configuration panel, which goes straight to the
// terminal, is redacted like the log.

async function runExplore(args: (appUrl: string) => string[]): Promise<{ code: number | null; log: string }> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-url-credentials-'));
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>Shop</h1></main>');
  });
  const model = scriptedModel([{ type: 'text', text: 'done' }]);
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    return await runCli(
      [
        'explore',
        ...args(`http://127.0.0.1:${appPort}/`),
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        join(directory, 'out'),
        '--max-steps',
        '2',
      ],
      { cwd: directory, modelPort },
    );
  } finally {
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a target address with a username and password is refused and never printed', async () => {
  const { code, log } = await runExplore((url) => [url.replace('http://', 'http://bob:hunter2@')]);
  assert.notEqual(code, 0, log);
  assert.match(log, /url must not contain a username or password/);
  assert.doesNotMatch(log, /hunter2/);
});

test('the configuration panel does not print a secret typed into the scope', async () => {
  const { log } = await runExplore((url) => [url, '--scope', 'call it with Authorization: Bearer abc123secret']);
  assert.match(log, /Configuration/);
  assert.match(log, /safety\s+only GET, HEAD, OPTIONS and QUERY pass/);
  assert.doesNotMatch(log, /abc123secret/);
});
