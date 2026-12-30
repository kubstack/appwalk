import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

// An application whose pages have the login name in their address. Only the second flow of a run starts on such an
// address without signing in on the way, so it is the one that shows whether the address was kept.

const USERNAME = 'marta.quill';
const HOME = `/people/${USERNAME}/`;

/** A flow that opens the notes from the page of the signed-in user. */
const OPENS_NOTES: ScriptedStep[] = [
  { type: 'tool_use', name: 'click', input: { locator: 'role=link[name="Notes"]' } },
  {
    type: 'tool_use',
    name: 'verifyExpectation',
    input: { expectationIndex: 1, assertion: 'visible', locator: 'role=heading[name="Your notes"]' },
  },
  {
    type: 'tool_use',
    name: 'flowComplete',
    input: { outcome: 'as_expected', title: 'Open the notes', summary: 'Opened the notes.' },
  },
];

function application(opened: string[]) {
  return createServer((req, res) => {
    const path = new URL(req.url!, 'http://app').pathname;
    const signedIn = req.headers.cookie?.includes('member=yes');
    opened.push(path);
    if (path === '/enter') {
      req.resume();
      res.writeHead(302, { location: HOME, 'set-cookie': 'member=yes; Path=/' }).end();
      return;
    }
    res.setHeader('content-type', 'text/html');
    if (!signedIn)
      res.end(
        '<form method="post" action="/enter"><input aria-label="Username"><input type="password"><button>Log in</button></form>',
      );
    else if (path === HOME) res.end(`<h1>Welcome</h1><a href="${HOME}notes">Notes</a>`);
    else if (path === `${HOME}notes`) res.end('<h1>Your notes</h1>');
    else res.writeHead(404).end('<h1>No such page</h1>');
  });
}

async function walk(startPath: string, script: ScriptedStep[]) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-login-name-'));
  const opened: string[] = [];
  const app = application(opened);
  const model = scriptedModel(script);
  const [appPort, modelPort] = [await listen(app), await listen(model)];
  try {
    const output = join(directory, 'out');
    const { log } = await runCli(
      [
        'run',
        `http://127.0.0.1:${appPort}${startPath}`,
        ...['--provider', 'anthropic', '--model', 'test-model', '--output', output],
        ...['--max-steps', '12', '--email', USERNAME, '--password', 'a-long-password'],
      ],
      { cwd: directory, modelPort },
    );
    const execution = join(output, readdirSync(output)[0]!);
    const files = readdirSync(execution, { recursive: true, encoding: 'utf8' });
    const read = (name: string) =>
      readFileSync(
        join(
          execution,
          files.find((file) => file.endsWith(name))!,
        ),
        'utf8',
      );
    return { log, opened, manifest: read('discovery.json'), spec: read('.spec.ts') };
  } finally {
    for (const server of [app, model]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

const confirmed = (manifest: string) =>
  (JSON.parse(manifest) as { flows: Array<{ replayConfirmed: boolean }> }).flows.map((flow) => flow.replayConfirmed);

test('a flow that starts on an address with the login name is replayed there, and its test opens it too', async () => {
  const { log, opened, manifest, spec } = await walk('/', [
    ...OPENS_NOTES,
    ...OPENS_NOTES,
    { type: 'text', text: 'done' },
  ]);

  assert.deepEqual(confirmed(manifest), [true, true], log);
  assert.deepEqual(
    opened.filter((path) => path.includes('REDACTED')),
    [],
  );
  assert.match(
    spec,
    /goto\('http:\/\/127\.0\.0\.1:\d+\/people\/' \+ encodeURIComponent\(credentials\('default'\)\.username\) \+ '\/'\)/,
  );
  for (const written of [manifest, spec]) assert.doesNotMatch(written, new RegExp(USERNAME));
});

test('an element named by a blanked value is refused with the reason, and never looked for', async () => {
  const { opened, manifest } = await walk('/', [
    { type: 'tool_use', name: 'navigate', input: { url: '/people/[REDACTED]/notes' } },
    ...OPENS_NOTES,
    { type: 'text', text: 'done' },
  ]);

  assert.deepEqual(confirmed(manifest), [true]);
  assert.ok(!opened.some((path) => path.includes('REDACTED')));
});

test('a login name that the given address shows is not blanked in it', async () => {
  const { log, manifest, spec } = await walk(HOME, [...OPENS_NOTES, ...OPENS_NOTES, { type: 'text', text: 'done' }]);

  assert.deepEqual(confirmed(manifest), [true, true], log);
  assert.doesNotMatch(manifest + spec, /REDACTED/);
});
