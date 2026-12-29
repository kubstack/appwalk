import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// The real command, cancelled while the model is still thinking: it must stop promptly, say it was cancelled
// and leave a report, with an exit code that CI can tell apart from a failure.

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

async function cancelRunWith(signal: 'SIGINT' | 'SIGTERM') {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-cancel-'));
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>Shop</h1><button>Buy</button></main>');
  });
  let modelRequested!: () => void;
  const requested = new Promise<void>((resolve) => (modelRequested = resolve));
  // A model that never answers: the run is waiting on it when the cancellation arrives.
  const model = createServer(() => modelRequested());
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    const output = join(directory, 'out');
    const child = spawn(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(process.cwd(), 'src/cli/index.ts'),
        'run',
        `http://127.0.0.1:${appPort}/`,
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        output,
        '--max-steps',
        '5',
      ],
      {
        cwd: directory,
        env: {
          ...process.env,
          ANTHROPIC_API_KEY: 'test-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`,
        },
      },
    );
    let log = '';
    child.stdout.on('data', (chunk) => (log += chunk));
    child.stderr.on('data', (chunk) => (log += chunk));
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    // A command that ends before it ever asked the model fails the test with its log instead of hanging it.
    const reachedModel = await Promise.race([requested.then(() => true), exited.then(() => false)]);
    assert.ok(reachedModel, `the command ended before asking the model:\n${log}`);
    const cancelledAt = Date.now();
    child.kill(signal);
    const code = await exited;
    clearTimeout(timer);
    const [execution] = existsSync(output) ? readdirSync(output) : [];
    const reportPath = execution ? join(output, execution, 'report.json') : '';
    return {
      code,
      log,
      secondsToStop: (Date.now() - cancelledAt) / 1000,
      report: existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : undefined,
      htmlExists: execution ? existsSync(join(output, execution, 'report.html')) : false,
    };
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test('Ctrl+C while the model is thinking writes a cancelled report and exits 130', async () => {
  const result = await cancelRunWith('SIGINT');
  assert.equal(result.code, 130, result.log);
  assert.ok(result.secondsToStop < 30, `stopped after ${result.secondsToStop}s`);
  assert.equal(result.report?.exitCode, 130);
  assert.equal(result.report?.summary.cancelled, true);
  assert.equal(result.report?.runs[0]?.stopReason, 'cancelled');
  assert.equal(result.htmlExists, true);
});

test('SIGTERM cancels the same way and exits 143', async () => {
  const result = await cancelRunWith('SIGTERM');
  assert.equal(result.code, 143, result.log);
  assert.equal(result.report?.exitCode, 143);
  assert.equal(result.report?.runs[0]?.stopReason, 'cancelled');
});

// The model here answers: it completes two flows, each by clicking Buy and reaching an order confirmation. The
// cancellation then arrives while the first flow is being replayed, so the second is never verified.
test('cancelling during replay stops before the remaining flows and generates no tests', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-cancel-replay-'));
  let rootRequests = 0;
  let replayStarted!: () => void;
  const replaying = new Promise<void>((resolve) => (replayStarted = resolve));
  const app = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/order-complete') {
      res.end('<main><h1>Thank you</h1><p>Your order has been placed.</p></main>');
      return;
    }
    // Requests for the page: exploration (start, second flow), then the replay of the first flow.
    if (req.url === '/' && ++rootRequests === 3) replayStarted();
    res.end('<main><h1>Shop</h1><button onclick="location.href=\'/order-complete\'">Buy</button></main>');
  });
  const script = [
    { type: 'tool_use', name: 'click', input: { locator: 'button' } },
    {
      type: 'tool_use',
      name: 'flowComplete',
      input: { outcome: 'as_expected', title: 'Buy first', summary: 'Bought the first item' },
    },
    { type: 'tool_use', name: 'click', input: { locator: 'button' } },
    {
      type: 'tool_use',
      name: 'flowComplete',
      input: { outcome: 'as_expected', title: 'Buy second', summary: 'Bought the second item' },
    },
  ];
  let answered = 0;
  const model = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const step = script[answered++] ?? { type: 'text', text: 'done' };
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          id: `msg_${answered}`,
          type: 'message',
          role: 'assistant',
          model: 'test-model',
          content: [step.type === 'text' ? step : { ...step, id: `toolu_${answered}` }],
          stop_reason: step.type === 'text' ? 'end_turn' : 'tool_use',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    const output = join(directory, 'out');
    const child = spawn(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(process.cwd(), 'src/cli/index.ts'),
        'run',
        `http://127.0.0.1:${appPort}/`,
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        output,
        '--max-steps',
        '2',
      ],
      {
        cwd: directory,
        env: {
          ...process.env,
          ANTHROPIC_API_KEY: 'test-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`,
        },
      },
    );
    let log = '';
    child.stdout.on('data', (chunk) => (log += chunk));
    child.stderr.on('data', (chunk) => (log += chunk));
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    const reachedReplay = await Promise.race([replaying.then(() => true), exited.then(() => false)]);
    assert.ok(reachedReplay, `the command ended before the replay started:\n${log}`);
    child.kill('SIGINT');
    const code = await exited;
    clearTimeout(timer);

    assert.equal(code, 130, log);
    const [execution] = readdirSync(output);
    const report = JSON.parse(readFileSync(join(output, execution!, 'report.json'), 'utf8'));
    assert.equal(report.runs[0].stopReason, 'cancelled');
    assert.equal(report.runs[0].flowsFound, 2);
    assert.ok(report.runs[0].replayConfirmed < 2, 'the second flow was not replayed');
    assert.equal(existsSync(join(output, execution!, 'discovered.spec.ts')), false, 'no tests are generated');
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// Same shape, but the cancellation arrives while the model is planning response scenarios for a confirmed flow.
test('cancelling while response scenarios are being planned stops the planner and generates no tests', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-cancel-planner-'));
  const app = createServer((req, res) => {
    if (req.url === '/api/orders/42') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'shipped', total: 10 }));
      return;
    }
    res.setHeader('content-type', 'text/html');
    if (req.url === '/order-complete') {
      res.end(
        `<main><h1>Thank you</h1><p>Your order has been placed.</p><p id="state"></p></main>
<script>fetch('/api/orders/42').then((r) => r.json()).then((o) => { document.getElementById('state').textContent = o.status; });</script>`,
      );
      return;
    }
    res.end('<main><h1>Shop</h1><button onclick="location.href=\'/order-complete\'">Buy</button></main>');
  });
  const script = [
    { type: 'tool_use', name: 'click', input: { locator: 'button' } },
    {
      type: 'tool_use',
      name: 'flowComplete',
      input: { outcome: 'as_expected', title: 'Buy', summary: 'Bought the item' },
    },
  ];
  let answered = 0;
  let plannerAsked!: () => void;
  const planning = new Promise<void>((resolve) => (plannerAsked = resolve));
  const model = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const step = script[answered++];
      // The third request is the planner's; it never gets an answer.
      if (!step) return plannerAsked();
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          id: `msg_${answered}`,
          type: 'message',
          role: 'assistant',
          model: 'test-model',
          content: [{ ...step, id: `toolu_${answered}` }],
          stop_reason: 'tool_use',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    const output = join(directory, 'out');
    const child = spawn(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(process.cwd(), 'src/cli/index.ts'),
        'run',
        `http://127.0.0.1:${appPort}/`,
        '--provider',
        'anthropic',
        '--model',
        'test-model',
        '--output',
        output,
        '--max-steps',
        '1',
        '--response-variant-max',
        '1',
      ],
      {
        cwd: directory,
        env: {
          ...process.env,
          ANTHROPIC_API_KEY: 'test-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}`,
        },
      },
    );
    let log = '';
    child.stdout.on('data', (chunk) => (log += chunk));
    child.stderr.on('data', (chunk) => (log += chunk));
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    const reachedPlanner = await Promise.race([planning.then(() => true), exited.then(() => false)]);
    assert.ok(reachedPlanner, `the command ended before the planner was asked:\n${log}`);
    const cancelledAt = Date.now();
    child.kill('SIGINT');
    const code = await exited;
    clearTimeout(timer);

    assert.equal(code, 130, log);
    assert.ok(Date.now() - cancelledAt < 30_000, 'the planner call was abandoned, not waited for');
    const [execution] = readdirSync(output);
    const report = JSON.parse(readFileSync(join(output, execution!, 'report.json'), 'utf8'));
    assert.equal(report.runs[0].stopReason, 'cancelled');
    assert.equal(report.runs[0].responseVariants[0].planningStatus, 'incomplete');
    assert.equal(existsSync(join(output, execution!, 'discovered.spec.ts')), false, 'no tests are generated');
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
