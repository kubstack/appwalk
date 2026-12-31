import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// A button that says how much there is ("Lists (1)") has another name as soon as there is more: when a later step of the
// walk adds something, and when the application is used between two runs of a test.

/** Lists behind a button that counts them. Each list is a button that counts its tasks. */
function listApplication() {
  const lists = ['Work'];
  const settings = { showsButton: true };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.method === 'POST') {
        lists.push(new URLSearchParams(body).get('name')!);
        return res.writeHead(303, { location: '/' }).end();
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<main><h1>Overview</h1><button>Notes (3)</button>
        ${settings.showsButton ? `<button onclick="panel.hidden = false">Lists (${lists.length})</button>` : ''}
        <div id="panel" hidden>${lists.map((name) => `<button onclick="says.textContent = '${name} is empty'">${name} (0)</button>`).join(' ')}
        <form method="post"><input name="name" aria-label="Name"><button>Add</button></form></div><p id="says"></p></main>`);
    });
  });
  return { server, lists, settings };
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const click = (name: string) => call('click', { locator: `role=button[name="${name}"]` });
const check = (locator: string) => call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator });
const done = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });

function runSuite(directory: string): Promise<{ status: unknown; output: string }> {
  const child = spawn(
    process.execPath,
    [join(process.cwd(), 'node_modules/playwright/cli.js'), 'test', '--reporter=list', '--workers=1', '--timeout=3000'],
    { cwd: directory, env: process.env },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, output })));
}

test('a button with a count in its name is found when the count has changed, in the replay and in the test', async () => {
  // Below the repository so the generated suite resolves `playwright/test`.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { server, lists, settings } = listApplication();
  const base = `http://127.0.0.1:${await listen(server)}/`;
  const model = scriptedModel([
    click('Lists (1)'),
    check('role=button[name="Add"]'),
    done('Open the lists'),
    click('Lists (1)'),
    call('fill', { locator: 'role=textbox[name="Name"]', value: 'Garden Club' }),
    click('Add'),
    click('Lists (2)'),
    click('Garden Club (0)'),
    check('text="Garden Club is empty"'),
    done('Add a list'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', base, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '10', '--allow-destructive'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { flows } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')).runs[0];
    assert.deepEqual(
      flows.map((flow: { title: string; replayConfirmed: boolean }) => [flow.title, flow.replayConfirmed]),
      [
        ['Open the lists', true],
        ['Add a list', true],
      ],
      log,
    );

    const spec = readFileSync(join(execution, 'discovered.spec.ts'), 'utf8');
    const again = join(directory, 'again');
    const generated = await runCli(['generate', execution, '--output', again], { cwd: directory, modelPort: 0 });
    assert.equal(readFileSync(join(again, readdirSync(again)[0]!, 'discovered.spec.ts'), 'utf8'), spec, generated.log);

    writeFileSync(join(execution, 'playwright.config.ts'), "export default { testMatch: 'discovered.spec.ts' };\n");
    lists.push('Home', 'Travel');
    const later = await runSuite(execution);
    assert.equal(later.status, 0, `${later.output}\n${spec}`);
    settings.showsButton = false;
    const without = await runSuite(execution);
    assert.match(without.output, /2 failed/, 'the other button with a count does not stand in for a missing one');
  } finally {
    for (const each of [server, model]) {
      each.closeAllConnections();
      each.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
