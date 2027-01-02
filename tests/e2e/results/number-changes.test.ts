import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// What a flow saves is still there when it runs again, so a number it changes is then another one. The change is what
// repeats: one task more, whether there were one or seven.

interface State {
  tasks: string[];
  quantity: number;
  /** Whether the button counts the tasks, or says 1 for ever. */
  counts: boolean;
}

/** Tasks behind a button that counts them, and a quantity that the form sets. The counter loads after the page. */
function taskApplication(counts = true) {
  const state: State = { tasks: ['Report'], quantity: 2, counts };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.method === 'POST') {
        const form = new URLSearchParams(body);
        if (req.url === '/tasks') state.tasks.push(form.get('task')!);
        else state.quantity = Number(form.get('quantity'));
        return res.writeHead(303, { location: '/' }).end();
      }
      if (req.url === '/count') {
        return void setTimeout(() => res.end(String(state.counts ? state.tasks.length : 1)), 200);
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<main><h1>Project</h1><button id="counter">Tasks (0)</button> <button>Notes (3)</button>
        <p id="total">Total $${state.tasks.length * 700}</p><p id="quantity">${state.quantity} pieces</p>
        <ul>${state.tasks.map((task) => `<li>${task}</li>`).join('')}</ul>
        <form method="post" action="/tasks"><input name="task" aria-label="Task"><button>Add</button></form>
        <form method="post" action="/quantity"><input name="quantity" aria-label="Quantity"><button>Save</button></form>
        </main><script>fetch('/count').then((answer) => answer.text()).then((count) => {
          counter.textContent = 'Tasks (' + count + ')';
        });</script>`);
    });
  });
  return { state, server };
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const click = (name: string) => call('click', { locator: `role=button[name="${name}"]` });
const fill = (name: string, value: string) => call('fill', { locator: `role=textbox[name="${name}"]`, value });
const check = (assertion: string, locator: string, more: Record<string, unknown> = {}) =>
  call('verifyExpectation', { expectationIndex: 1, assertion, locator, ...more });
const done = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });
const ADD_TASK = [fill('Task', 'Buy oat milk'), click('Add'), check('visible', 'text="Buy oat milk"')];
const COUNTER = check('visible', 'role=button[name="Tasks (2)"]');

function specsIn(execution: string): string {
  const files = readdirSync(execution).filter((name) => name.endsWith('.spec.ts'));
  return files.map((name) => readFileSync(join(execution, name), 'utf8')).join('\n');
}

function runSuite(directory: string): Promise<string> {
  writeFileSync(join(directory, 'playwright.config.ts'), "export default { testMatch: '*.spec.ts' };\n");
  const child = spawn(
    process.execPath,
    [join(process.cwd(), 'node_modules/playwright/cli.js'), 'test', '--reporter=list', '--workers=1'],
    { cwd: directory, env: process.env },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return new Promise((resolve) => child.on('close', () => resolve(output)));
}

interface Walked {
  flows: Array<{ replayConfirmed: boolean; finding?: { status: string } }>;
  execution: string;
  spec: string;
  state: State;
  /** What the model was sent, in order. */
  requests: string[];
}

async function walk(
  { script, options = [], counts }: { script: ScriptedStep[]; options?: string[]; counts?: boolean },
  examine: (walked: Walked) => Promise<void> | void,
): Promise<void> {
  // Below the repository so the generated suite resolves `playwright/test`.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { state, server } = taskApplication(counts);
  const requests: string[] = [];
  const model = scriptedModel(script, (_headers, body) => requests.push(body));
  try {
    const { log } = await runCli(
      [
        ...['run', `http://127.0.0.1:${await listen(server)}/`, '--provider', 'anthropic', '--model', 'test-model'],
        ...['--persona', 'noah', '--output', join(directory, 'out'), '--max-steps', '9', '--allow-destructive'],
        ...options,
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { flows } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')).runs[0];
    assert.equal(flows[0]?.replayConfirmed || flows[0]?.finding?.status === 'confirmed', true, log);
    const spec = specsIn(execution);
    const again = join(directory, 'again');
    const generated = await runCli(['generate', execution, '--output', again], { cwd: directory, modelPort: 0 });
    assert.equal(specsIn(join(again, readdirSync(again)[0]!)), spec, generated.log);
    await examine({ flows, execution, spec, state, requests });
  } finally {
    for (const each of [server, model]) {
      each.closeAllConnections();
      each.close();
    }
  }
}

test('a number the flow changes is checked by its change, in the replay and in the test', () =>
  walk(
    {
      script: [
        ...ADD_TASK,
        COUNTER,
        check('containsText', '#total', { value: '$1400' }),
        check('count', 'role=listitem', { expectedCount: 2 }),
        fill('Quantity', '5'),
        click('Save'),
        check('containsText', '#quantity', { value: '5 pieces' }),
        done('Add a task'),
      ],
    },
    async ({ execution, spec, state }) => {
      assert.equal(spec.match(/\.expectBy\(/g)?.length, 3, spec);
      assert.match(spec, /#quantity'\)\)\.toContainText\('5 pieces'\)/, 'a number that the flow sets stays exact');
      state.tasks.push('Home', 'Travel', 'Garden');
      const later = await runSuite(execution);
      assert.match(later, /1 passed/, `${later}\n${spec}`);
      state.counts = false;
      const broken = await runSuite(execution);
      assert.match(broken, /the numbers after the change, 1 before it/, 'a counter that stopped is found');
    },
  ));

test('the test of a counter that does not count passes once it is repaired', () =>
  walk(
    {
      counts: false,
      options: ['--scope', 'the tasks', '--expect', 'The button counts the tasks'],
      script: [
        ...ADD_TASK,
        COUNTER,
        call('flowComplete', {
          ...{ title: 'Wrong count', summary: 'Wrong count', outcome: 'problem', problem: 'The button says 1' },
          ...{ failedChecks: [2], brokenExpectations: [1], pageFault: 'none' },
        }),
      ],
    },
    async ({ flows, execution, spec, state }) => {
      assert.equal(flows[0]!.finding?.status, 'confirmed');
      assert.match(await runSuite(execution), /1 failed/);
      state.counts = true;
      const repaired = await runSuite(execution);
      assert.match(repaired, /1 passed/, `${repaired}\n${spec}`);
    },
  ));

test('an agent that left a count unchecked is asked about it once', () =>
  walk(
    { script: [...ADD_TASK, done('Add a task'), COUNTER, done('Add a task'), { type: 'text', text: 'Done.' }] },
    ({ requests, spec }) => {
      const asked = requests.findIndex((body) => body.includes('no check looked at what these counts'));
      assert.equal(asked, 4, 'right after the flow was called complete');
      const question = JSON.stringify(JSON.parse(requests[asked]!).messages.at(-1));
      assert.match(question, /Tasks \(1\)[^]*now says[^]*Tasks \(2\)/);
      assert.match(question, /Notes \(3\)[^]*says the same as before/);
      assert.equal(requests.filter((body) => body.includes('Not completed yet')).length, 2, 'not asked again');
      assert.match(spec, /\.expectBy\(/);
    },
  ));
