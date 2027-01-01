import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';
import type { DiscoveryManifest } from '../../../src/execution/manifest.js';

/** Notes kept on the server, each on its own numbered page, for one user whose session ends when they sign out. */
function notesApplication({ failsLogin = () => false }: { failsLogin?: (notesSoFar: number) => boolean } = {}) {
  const notes = new Map<number, string>();
  const sessions = new Set<string>();
  let nextId = 1;
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const go = (to: string, cookie?: string) => {
        res.writeHead(303, { location: to, ...(cookie ? { 'set-cookie': cookie } : {}) });
        res.end();
      };
      const page = (html: string) => {
        res.setHeader('content-type', 'text/html');
        res.end(`<main>${html}</main>`);
      };
      const session = /session=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      if (req.url === '/login') {
        if (req.method !== 'POST' && failsLogin(notes.size))
          return page('<form><input name="p" type="password"></form><p>Try again later</p>');
        if (req.method !== 'POST')
          return page(
            '<form method="post"><label>Username<input name="u"></label><label>Password<input name="p" type="password"></label><button>Log in</button></form>',
          );
        const id = `s${sessions.size}${Date.now()}`;
        sessions.add(id);
        return go('/', `session=${id}; Path=/`);
      }
      if (!session || !sessions.has(session)) return go('/login');
      if (req.url === '/logout') {
        sessions.delete(session);
        return go('/login');
      }
      if (req.url === '/notes') {
        notes.set(nextId, form.get('title') ?? '');
        nextId += 1;
        return go('/');
      }
      const id = Number(/^\/notes\/(\d+)/.exec(req.url ?? '')?.[1]);
      if (req.url?.endsWith('/delete')) {
        notes.delete(id);
        return go('/');
      }
      if (id) {
        if (!notes.has(id)) return page('<h1>Not found</h1>');
        return page(
          `<h1>${escape(notes.get(id)!)}</h1><form method="post" action="/notes/${id}/delete"><button>Delete</button></form>`,
        );
      }
      return page(
        `<h1>Notes</h1><form method="post" action="/notes"><input name="title" aria-label="Title"><button>Add</button></form><ul>${[
          ...notes,
        ]
          .map(([key, title]) => `<li class="note"><a href="/notes/${key}">${escape(title)}</a></li>`)
          .join('')}</ul><form method="post" action="/logout"><button>Sign out</button></form>`,
      );
    });
  });
  return { server, notes };
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const done = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });
const addNote = (title: string) => [
  call('fill', { locator: 'role=textbox[name="Title"]', value: title }),
  call('click', { locator: 'role=button[name="Add"]' }),
];

test('flows replay, and their tests run again and again, over the records earlier runs left', async () => {
  // Below the repository so the generated suite resolves `playwright/test`.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  const { server, notes } = notesApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    // The record is named by its link, by its own address, and by an element every record has.
    ...addNote('Water the plants'),
    call('verifyExpectation', {
      expectationIndex: 1,
      assertion: 'visible',
      locator: 'role=link[name="Water the plants"]',
    }),
    call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'li[class~="note"]' }),
    call('click', { locator: 'a[href="/notes/1"]' }),
    call('verifyExpectation', {
      expectationIndex: 1,
      assertion: 'containsText',
      locator: 'h1',
      value: 'Water the plants',
    }),
    done('Open a new note'),
    // What it creates it deletes, so on the next run the record it had then is gone.
    ...addNote('Temporary'),
    call('click', { locator: 'a[href="/notes/2"]' }),
    call('click', { locator: 'role=button[name="Delete"]' }),
    call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'role=textbox[name="Title"]' }),
    done('Delete a new note'),
    call('click', { locator: 'role=button[name="Sign out"]' }),
    call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'role=button[name="Log in"]' }),
    done('Sign out'),
    // The sign-out ended the session every flow starts from, so this one starts with a new one.
    ...addNote('Call the plumber'),
    call('verifyExpectation', {
      expectationIndex: 1,
      assertion: 'visible',
      locator: 'role=link[name="Call the plumber"]',
    }),
    done('Add a note after signing out'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '16', '--allow-destructive'],
        ...['-e', 'qa_owner_7f', '-p', 'secret-pass-42'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const report = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8'));
    assert.deepEqual(
      report.runs[0].flows.map((flow: { title: string; replayConfirmed: boolean }) => [
        flow.title,
        flow.replayConfirmed,
      ]),
      [
        ['Open a new note', true],
        ['Delete a new note', true],
        ['Sign out', true],
        ['Add a note after signing out', true],
      ],
      log,
    );
    assert.equal(notes.size, 4, 'exploration and replay each left the two notes that are not deleted');
    const { flows } = JSON.parse(readFileSync(join(execution, 'discovery.json'), 'utf8')) as DiscoveryManifest;
    const [first, ...later] = flows.map(({ signIn }) => signIn);
    assert.ok(first, 'every flow names the sign-in it started from');
    assert.deepEqual(
      later.map((signIn) => signIn === first),
      [true, true, false],
      'the flow after the one that signed out started from a new one',
    );

    writeFileSync(join(execution, 'package.json'), '{"type":"module"}');
    for (const run of ['first', 'second']) {
      const child = spawn(
        process.execPath,
        [join(process.cwd(), 'node_modules/playwright/cli.js'), 'test', '--reporter=line', '--workers=1'],
        { cwd: execution, env: process.env },
      );
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      const status = await new Promise((resolve) => child.on('close', resolve));
      assert.equal(status, 0, `${run} run\n${output}`);
    }
    assert.equal(new Set(notes.values()).size, 8, 'every run named its note anew');
  } finally {
    server.closeAllConnections();
    model.closeAllConnections();
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a replay that cannot sign in is reported on its flow, and the other flows are still replayed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-failed-login-'));
  // Once both flows are explored. The replay of the second one starts from the stored state and needs no login.
  const { server } = notesApplication({ failsLogin: (notesSoFar) => notesSoFar === 2 });
  const base = `http://127.0.0.1:${await listen(server)}`;
  const seesNote = (title: string) =>
    call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: `role=link[name="${title}"]` });
  const model = scriptedModel([
    ...[...addNote('First note'), seesNote('First note'), done('First')],
    ...[...addNote('Second note'), seesNote('Second note'), done('Second')],
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '6', '--allow-destructive'],
        ...['-e', 'qa_owner_7f', '-p', 'secret-pass-42'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const [first, second] = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')).runs[0].flows;
    assert.equal(first.replayConfirmed, false);
    assert.match(first.replayFailure.reason, /clean session for the replay could not be started/, log);
    assert.match(first.replayFailure.error, /No field for the username was found/);
    assert.equal(second.replayConfirmed, true, log);
  } finally {
    server.closeAllConnections();
    model.closeAllConnections();
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
