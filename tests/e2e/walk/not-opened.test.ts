import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel } from '../scripted-model.js';

/** Runs two personas, one after the other, on an application that answers as `serve` does. */
async function runTwoPersonas(serve: RequestListener) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-not-opened-'));
  const app = createServer(serve);
  let asked = 0;
  const model = scriptedModel([{ type: 'text', text: 'Nothing to do.' }], () => (asked += 1));
  try {
    const config = join(directory, 'appwalk.yaml');
    writeFileSync(
      config,
      `version: 1
url: http://127.0.0.1:${await listen(app)}/
provider: anthropic
model: test-model
maxConcurrentPersonas: 1
runs:
  - { name: first, persona: noah }
  - { name: second, persona: max }
`,
    );
    const output = join(directory, 'out');
    const { code, log } = await runCli(['run', '--config', config, '--output', output], {
      cwd: directory,
      modelPort: await listen(model),
    });
    const [execution] = existsSync(output) ? readdirSync(output) : [];
    const report = execution && JSON.parse(readFileSync(join(output, execution, 'report.json'), 'utf8'));
    return { code, log, asked, report };
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test('an application that nobody could open leaves a message and no report', async () => {
  const { code, log, asked, report } = await runTwoPersonas((_req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' }).end('upstream connect error');
  });
  assert.equal(code, 2, log);
  assert.match(log, /could not be opened, so nothing was tested and there is no report\.[\s\S]*HTTP 503/);
  assert.equal(report, undefined, log);
  assert.equal(asked, 0, 'the model is not asked about a page that did not open');
});

test('one persona that got in is enough for a report, which says that the other did not', async () => {
  let toRefuse = 3;
  const { code, log, report } = await runTwoPersonas((req, res) => {
    const refused = req.url === '/' && toRefuse-- > 0;
    res.writeHead(refused ? 503 : 200, { 'content-type': 'text/html' });
    res.end(refused ? 'upstream connect error' : '<main><h1>Shop</h1></main>');
  });
  assert.equal(code, 2, log);
  assert.match(report.runs[0].error, /did not open\. The answer was HTTP 503/);
  assert.equal(report.runs[1].error, undefined, log);
  assert.deepEqual(report.findings, []);
});
