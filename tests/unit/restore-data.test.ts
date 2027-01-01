import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { RestoreDataError, restoreData } from '../../src/execution/restore-data.js';
import { Logger } from '../../src/logging/logger.js';
import { Redactor } from '../../src/security/redaction.js';

const node = JSON.stringify(process.execPath);

/** Runs `script` with Node as the command, in a folder of its own. */
async function withCommand(
  script: string,
  check: (run: (signal?: AbortSignal) => Promise<void>, directory: string) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-restore-'));
  writeFileSync(join(directory, 'restore.mjs'), script);
  const context = { logger: new Logger('quiet'), redactor: new Redactor(['secret-token']) };
  try {
    await check(
      (signal) => restoreData({ command: `${node} restore.mjs`, directory }, { ...context, signal }),
      directory,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the command runs in its folder and does not get the key of the model', async () => {
  process.env.OPENAI_API_KEY = 'the-key';
  process.env.APPWALK_TEST_DATABASE = 'shop';
  const script = `import { writeFileSync } from 'node:fs';
writeFileSync('seen.txt', [process.env.APPWALK_TEST_DATABASE, process.env.OPENAI_API_KEY].join());`;
  try {
    await withCommand(script, async (run, directory) => {
      await run();
      assert.equal(readFileSync(join(directory, 'seen.txt'), 'utf8'), 'shop,');
    });
  } finally {
    delete process.env.OPENAI_API_KEY;
    delete process.env.APPWALK_TEST_DATABASE;
  }
});

test('a command that fails says why, without secrets', async () => {
  await withCommand(`console.error('no database for secret-token'); process.exit(3);`, async (run) => {
    await assert.rejects(run(), (error: Error) => {
      assert.ok(error instanceof RestoreDataError);
      assert.match(error.message, /could not be restored: the command ended with code 3\. no database for/);
      assert.doesNotMatch(error.message, /secret-token/);
      return true;
    });
  });
});

test('a server that the command leaves running does not hold up the flow', async () => {
  const script = `import { spawn } from 'node:child_process';
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'inherit', detached: true }).unref();`;
  await withCommand(script, async (run) => {
    const started = Date.now();
    await run();
    assert.ok(Date.now() - started < 6000);
  });
});

test('a cancelled run stops the command and everything it started', async () => {
  const late = `setTimeout(() => require('node:fs').writeFileSync('late.txt', ''), 2500)`;
  const script = `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
spawn(process.execPath, ['-e', ${JSON.stringify(late)}], { stdio: 'inherit' });
writeFileSync('started.txt', '');`;
  await withCommand(script, async (run, directory) => {
    const controller = new AbortController();
    const running = assert.rejects(run(controller.signal), /cancelled/);
    while (!existsSync(join(directory, 'started.txt'))) await sleep(20);
    controller.abort(new Error('cancelled'));
    await running;
    await sleep(3000);
    assert.equal(existsSync(join(directory, 'late.txt')), false);
  });
});
