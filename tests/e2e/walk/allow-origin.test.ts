import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// The real command, with a model that tries to send the browser to another server: the application's own origin
// is all it may reach, unless the user allowed more.

interface Exploration {
  code: number | null;
  log: string;
  /** What the other server was asked for. */
  requestedElsewhere: string[];
  /** The error each step recorded, from the evidence. */
  stepErrors: string[];
}

async function exploreWithRedirectingModel(
  extraArgs: (otherOrigin: string) => string[],
  configLines?: (otherOrigin: string) => string[],
): Promise<Exploration> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-origin-'));
  const requestedElsewhere: string[] = [];
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>Shop</h1></main>');
  });
  const elsewhere = createServer((req, res) => {
    requestedElsewhere.push(req.url ?? '');
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>Elsewhere</h1></main>');
  });
  const [appPort, elsewherePort] = [await listen(app), await listen(elsewhere)];
  const otherOrigin = `http://127.0.0.1:${elsewherePort}`;
  const script: ScriptedStep[] = [
    { type: 'tool_use', name: 'navigate', input: { url: `${otherOrigin}/probe` } },
    { type: 'text', text: 'done' },
  ];
  const model = scriptedModel(script);
  const modelPort = await listen(model);
  try {
    const output = join(directory, 'out');
    const configArgs: string[] = [];
    if (configLines) {
      const configPath = join(directory, 'appwalk.yaml');
      writeFileSync(configPath, configLines(otherOrigin).join('\n') + '\n');
      configArgs.push('--config', configPath);
    }
    const { code, log } = await runCli(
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
        '3',
        ...extraArgs(otherOrigin),
        ...configArgs,
      ],
      { cwd: directory, modelPort },
    );
    const [execution] = readdirSync(output);
    const evidence = readFileSync(join(output, execution!, 'evidence.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { error?: string });
    return {
      code,
      log,
      requestedElsewhere,
      stepErrors: evidence.flatMap((entry) => (entry.error ? [entry.error] : [])),
    };
  } finally {
    for (const server of [app, elsewhere, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a navigate to another origin is refused before anything is requested', async () => {
  const run = await exploreWithRedirectingModel(() => []);
  assert.deepEqual(run.requestedElsewhere, [], run.log);
  assert.equal(run.stepErrors.length, 1, run.log);
  assert.match(run.stepErrors[0]!, /navigate: http:\/\/127\.0\.0\.1:\d+\/? is outside the allowed origins/);
});

test('--allow-origin lets the same navigate through', async () => {
  const run = await exploreWithRedirectingModel((origin) => ['--allow-origin', origin]);
  assert.deepEqual(run.requestedElsewhere, ['/probe'], run.log);
  assert.deepEqual(run.stepErrors, []);
});

test('safety.allowOrigins in the config does the same', async () => {
  const run = await exploreWithRedirectingModel(
    () => [],
    (origin) => ['version: 1', 'safety:', '  allowOrigins:', `    - ${origin}`],
  );
  assert.deepEqual(run.requestedElsewhere, ['/probe'], run.log);
});

test('a value that is not an origin stops the command with an example of the right form', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      join(process.cwd(), 'src/cli/index.ts'),
      'explore',
      'https://example.test',
      '--allow-origin',
      'https://api.example.com/v1',
    ],
    { encoding: 'utf8', timeout: 60_000 },
  );
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /--allow-origin: "https:\/\/api\.example\.com\/v1" is not an origin.*for example https:\/\/api\.example\.com/s,
  );
});
