// Runs the package as a user gets it: built, packed, installed into an empty project, and started from there. The
// tests run the TypeScript sources; this is the one check that the published bundle itself works, including the parts
// that depend on where the files sit once bundled (the upload directory, the version, the command-line entry).
//
//   npm run test:package
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BUNDLED_PACKAGES } from './bundled-packages.mjs';

const projectRoot = resolve(import.meta.dirname, '..');
const workDirectory = mkdtempSync(join(tmpdir(), 'appwalk-package-'));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function listen(server) {
  return new Promise((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen(server.address().port)));
}

/** An endpoint shaped like the Anthropic API that uploads a file and then says it is done. */
function scriptedModel(script) {
  let answered = 0;
  return createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const step = script[Math.min(answered++, script.length - 1)];
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          id: `msg_${answered}`,
          type: 'message',
          role: 'assistant',
          model: 'smoke-model',
          content: [step.type === 'text' ? step : { ...step, id: `toolu_${answered}` }],
          stop_reason: step.type === 'text' ? 'end_turn' : 'tool_use',
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
    });
  });
}

/** Each step of a chat starts the program again, so a command that only talks to the running walk has to start without
 * the browser and model libraries. Here they cannot be loaded at all: Playwright by its name, the bundled AI SDKs by the
 * file the build puts them in. */
function assertChatLoadsNoLargeLibrary(binary, bundledFiles) {
  if (!bundledFiles.some((file) => /^ai-sdks-.*\.mjs$/.test(file))) throw new Error('The AI SDKs have no own file');
  const refuseLargeLibraries = `import { registerHooks } from 'node:module';
    registerHooks({ resolve(name, context, next) {
      if (/^(playwright|\\.\\/ai-sdks-)/.test(name)) throw new Error('A chat command loads ' + name);
      return next(name, context);
    } });`;
  const preload = `--import=data:text/javascript,${encodeURIComponent(refuseLargeLibraries)}`;
  run(binary, ['chat'], { env: { ...process.env, NODE_OPTIONS: preload } });
}

const servers = [];
try {
  console.log('Building and packing ...');
  run('npm', ['run', 'build'], { cwd: projectRoot });
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', workDirectory], { cwd: projectRoot }));
  const tarball = join(workDirectory, packed[0].filename);

  console.log('Installing the package into an empty project ...');
  const project = join(workDirectory, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), '{"name":"smoke","private":true,"type":"commonjs"}');
  // The browser on this machine belongs to the Playwright version this repository is locked to, so the installed
  // package gets that version, not the newest one its range allows.
  const lockedPlaywright = JSON.parse(
    readFileSync(join(projectRoot, 'node_modules', 'playwright', 'package.json'), 'utf8'),
  ).version;
  run('npm', ['install', '--no-audit', '--no-fund', tarball, `playwright@${lockedPlaywright}`], { cwd: project });
  const binary = join(project, 'node_modules', '.bin', 'appwalk');

  const expectedVersion = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')).version;
  const version = run(binary, ['--version']).trim();
  if (version !== expectedVersion) throw new Error(`appwalk --version printed "${version}", not ${expectedVersion}`);
  if (!run(binary, ['--help']).startsWith('Usage:')) throw new Error('appwalk --help did not print the usage');
  if (!run(binary, ['chat']).includes('prepare')) throw new Error('appwalk chat did not print its guide');
  const bundle = join(project, 'node_modules', '@kubstack', 'appwalk', 'dist');
  assertChatLoadsNoLargeLibrary(binary, readdirSync(bundle));

  // These libraries travel inside the bundle, with their licenses, and must not be installed next to it as well.
  const installed = readdirSync(join(project, 'node_modules'));
  const notices = readFileSync(join(bundle, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  for (const library of BUNDLED_PACKAGES) {
    if (installed.includes(library.split('/')[0])) throw new Error(`Installing appwalk also installed ${library}`);
    if (!notices.includes(`## ${library} `)) throw new Error(`The license of the bundled ${library} is missing`);
  }

  console.log('Exploring a page with the installed command ...');
  mkdirSync(join(project, 'agent-inputs', 'uploads'), { recursive: true });
  writeFileSync(join(project, 'agent-inputs', 'uploads', 'smoke.txt'), 'uploaded by the package smoke test\n');
  const app = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end('<main><h1>Upload</h1><input id="file" type="file" aria-label="Attachment"></main>');
  });
  const model = scriptedModel([
    { type: 'tool_use', name: 'uploadFile', input: { locator: '#file', filePaths: ['smoke.txt'] } },
    { type: 'text', text: 'done' },
  ]);
  servers.push(app, model);
  const [appPort, modelPort] = [await listen(app), await listen(model)];

  const output = join(project, 'out');
  const child = spawn(
    binary,
    [
      'explore',
      `http://127.0.0.1:${appPort}/`,
      '--provider',
      'anthropic',
      '--model',
      'smoke-model',
      '--output',
      output,
      '--max-steps',
      '3',
    ],
    {
      cwd: project,
      env: { ...process.env, ANTHROPIC_API_KEY: 'smoke-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}` },
    },
  );
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  const killer = setTimeout(() => child.kill('SIGKILL'), 120_000);
  await new Promise((resolveClose) => child.on('close', resolveClose));
  clearTimeout(killer);

  const execution = existsSync(output) ? run('ls', [output]).trim().split('\n')[0] : undefined;
  const evidencePath = execution ? join(output, execution, 'evidence.jsonl') : undefined;
  if (!evidencePath || !existsSync(evidencePath)) throw new Error(`The command wrote no evidence.\n${log}`);
  const entries = readFileSync(evidencePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const upload = entries.find((entry) => entry.toolCall?.name === 'uploadFile');
  if (!upload) throw new Error(`The agent never reached the upload.\n${log}`);
  if (upload.error) throw new Error(`The upload failed in the installed package: ${upload.error}\n${log}`);

  console.log(`ok: appwalk ${version} from the packed tarball explored a page and uploaded a file.`);
} finally {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(workDirectory, { recursive: true, force: true });
}
