import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ExecutionReport } from '../../../src/report/contract.js';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

const showOrder: ScriptedStep = { type: 'tool_use', name: 'click', input: { locator: 'role=button[name="Order"]' } };
const checkOrder: ScriptedStep = {
  type: 'tool_use',
  name: 'verifyExpectation',
  input: { expectationIndex: 1, locator: '#order', assertion: 'containsText', value: 'Paid' },
};
const complete: ScriptedStep = {
  type: 'tool_use',
  name: 'flowComplete',
  input: { title: 'Read the order', summary: 'The order shows that it is paid.', outcome: 'as_expected' },
};
const invalid: ScriptedStep = { type: 'tool_use', name: 'flowComplete', input: {} };
const stop: ScriptedStep = { type: 'text', text: 'Everything is done.' };

async function walk(script: ScriptedStep[], maxSteps: number) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-coverage-'));
  const app = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(
      `<html lang="en"><title>Orders</title><main><h1>Orders</h1><button onclick="order.textContent = 'Paid'">Order</button><p id="order"></p></main></html>`,
    );
  });
  const model = scriptedModel(script);
  try {
    const { code, log } = await runCli(
      [
        ...['run', `http://127.0.0.1:${await listen(app)}/`, '--provider', 'anthropic', '--model', 'test-model'],
        ...['--output', join(directory, 'out'), '--max-steps', String(maxSteps)],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { runs, summary } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')) as ExecutionReport;
    return { code, log, stopReason: runs[0]!.stopReason, incomplete: summary.coverageIncomplete };
  } finally {
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a persona that ends the exploration when it is done leaves no warning about the coverage', async () => {
  const { code, log, stopReason, incomplete } = await walk([showOrder, checkOrder, complete, stop], 8);
  assert.equal(stopReason, 'agent_stopped');
  assert.equal(incomplete, false, log);
  assert.equal(code, 0, log);
  assert.doesNotMatch(log, /coverage incomplete|before the next flow was completed/i);
});

for (const [name, script, maxSteps, reason, cause] of [
  [
    'without progress',
    [showOrder, checkOrder, complete, invalid],
    8,
    'no_progress',
    'the exploration stopped without progress in 1 run',
  ],
  [
    'by the action budget',
    [showOrder, checkOrder, complete, showOrder, stop],
    3,
    'budget_exhausted',
    'the action budget ran out in 1 run',
  ],
] as const) {
  test(`an exploration stopped ${name} is incomplete in the log and in the report alike`, async () => {
    const { code, log, stopReason, incomplete } = await walk([...script], maxSteps);
    assert.equal(stopReason, reason, log);
    assert.equal(incomplete, true);
    assert.equal(code, 3, log);
    assert.match(log, new RegExp(`Coverage incomplete: ${cause}`));
    assert.match(log, new RegExp(`inconclusive — coverage incomplete: ${cause}`), 'the result says the same');
  });
}
