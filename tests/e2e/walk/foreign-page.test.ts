import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { EvidenceEntry } from '../../../src/evidence/log.js';
import type { ExecutionReport } from '../../../src/report/contract.js';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

// The real command: one link opens a failing page of another site in a new tab, one button calls a failing service of
// another site from the application's own page.

test('the report leaves out the errors of another site, and keeps the ones of the application', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-foreign-'));
  const elsewhere = createServer((req, res) => {
    res.statusCode = req.url === '/' ? 200 : 500;
    res.setHeader('content-type', 'text/html');
    res.setHeader('access-control-allow-origin', '*');
    res.end(
      '<h1>Elsewhere</h1><script src="/broken.js"></script><script>setTimeout(() => { throw new Error("theirs"); })</script>',
    );
  });
  const elsewherePort = await listen(elsewhere);
  // `localhost` and `127.0.0.1` are two sites served by one machine.
  const otherSite = `http://localhost:${elsewherePort}`;
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(
      `<h1>Shop</h1><a href="${otherSite}/" target="_blank">Source</a>
       <button onclick="fetch('${otherSite}/prices').catch(() => {})">Prices</button>`,
    );
  });
  const appPort = await listen(app);
  const model = scriptedModel([
    { type: 'tool_use', name: 'click', input: { locator: 'role=button[name="Prices"]' } },
    { type: 'tool_use', name: 'click', input: { locator: 'role=link[name="Source"]' } },
    { type: 'tool_use', name: 'waitFor', input: { locator: 'role=heading[name="Shop"]' } },
    { type: 'text', text: 'done' },
  ]);
  const modelPort = await listen(model);
  try {
    const output = join(directory, 'out');
    const { log } = await runCli(
      [
        'explore',
        `http://127.0.0.1:${appPort}/`,
        ...['--provider', 'anthropic', '--model', 'test-model', '--output', output, '--max-steps', '4'],
      ],
      { cwd: directory, modelPort },
    );
    const execution = join(output, readdirSync(output)[0]!);
    const evidence = readFileSync(join(execution, 'evidence.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => (JSON.parse(line) as EvidenceEntry).runtimeErrors ?? []);
    assert.ok(
      evidence.some(({ message, foreignPage }) => message === 'theirs' && foreignPage),
      log,
    );

    const report = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')) as ExecutionReport;
    const reported = report.runs.flatMap(({ runtimeErrors }) =>
      runtimeErrors.map(({ url, message }) => url ?? message),
    );
    assert.deepEqual([...new Set(reported)], [`${otherSite}/prices`], log);
    const failed = report
      .coverage!.groups.flatMap(({ endpoints }) => endpoints)
      .filter(({ errorVisits }) => errorVisits > 0)
      .map(({ path }) => path);
    assert.deepEqual(failed, ['/prices']);
  } finally {
    for (const server of [app, elsewhere, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
