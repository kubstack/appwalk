import { RESTORE_TIMEOUT_MS } from '../../limits.js';

/**
 * Runs the command as `execution/restore-data.ts` does before a flow: keep both in step. `directory` is relative to the
 * tests, so that they can be shared together with the project.
 */
export function generatedRestoreDataHelper({ command, directory }: { command: string; directory: string }): string {
  return `import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'playwright/test';
import { suiteFile } from './suite-file.js';

/** Puts the data of the application back, as \`restoreData\` in the config of Appwalk says. */
const COMMAND = ${JSON.stringify(command)};
/** The folder the command runs in, from the folder of the tests. */
const DIRECTORY = ${JSON.stringify(directory)};
const TIMEOUT_MS = ${RESTORE_TIMEOUT_MS};

export async function restoreData(): Promise<void> {
  // The time of the command is not time of the test. Zero means that the project has no limit.
  const { timeout } = test.info();
  if (timeout > 0) test.setTimeout(timeout + TIMEOUT_MS);
  const problem = await run();
  if (problem !== undefined) throw new Error('The data could not be restored, so nothing was tested: ' + problem);
}

function run(): Promise<string | undefined> {
  return new Promise((done) => {
    const isWindows = process.platform === 'win32';
    const child = spawn(COMMAND, {
      shell: true,
      cwd: resolve(suiteFile(), DIRECTORY),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
    });
    let output = '';
    const collect = (chunk: Buffer): void => {
      output = (output + chunk.toString()).slice(-500);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const finish = (problem?: string): void => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      done(problem);
    };
    const timer = setTimeout(() => {
      if (isWindows) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      else if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      finish('the command took longer than ' + TIMEOUT_MS / 1000 + ' seconds.');
    }, TIMEOUT_MS);
    child.once('error', ({ message }) => finish(message));
    child.once('exit', (code, signal) => {
      if (code === 0) return finish();
      const fail = (): void => finish('the command ended with ' + (signal ?? 'code ' + code) + '. ' + output.trim());
      child.once('close', fail);
      setTimeout(fail, 500).unref();
    });
  });
}
`;
}
