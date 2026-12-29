import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

// `--quiet` is for automation: the result and errors, not the panel that restates the configuration.
for (const [flag, panelShown] of [
  ['--quiet', false],
  ['--verbose', true],
] as const) {
  test(`${flag} ${panelShown ? 'shows' : 'leaves out'} the Configuration panel`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'appwalk-quiet-'));
    const app = createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<main><h1>Shop</h1></main>');
    });
    const model = scriptedModel([{ type: 'text', text: 'done' }]);
    const [appPort, modelPort] = [await listen(app), await listen(model)];
    try {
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
          flag,
        ],
        { cwd: directory, modelPort },
      );
      assert.equal(/\[Configuration\]/.test(log), panelShown, log);
      assert.match(log, /\[Summary\]/, 'the result is shown either way');
    } finally {
      for (const server of [app, model]) {
        server.closeAllConnections();
        server.close();
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
