import { spawn, type ChildProcess } from 'node:child_process';
import { PROVIDER_API_KEY_ENV } from '../config.js';
import { RESTORE_TIMEOUT_MS } from '../limits.js';
import type { Logger } from '../logging/logger.js';
import type { Redactor } from '../security/redaction.js';

/** The command of the user that puts the data of the application back, and the folder it runs in. */
export interface RestoreCommand {
  command: string;
  directory: string;
}

/** The data could not be restored, which says nothing about the application. */
export class RestoreDataError extends Error {}

/** As much of the output as an error quotes: the end, where a command says why it failed. */
const QUOTED_OUTPUT = 500;
/** How long the rest of the output may take after a command that failed has ended. */
const OUTPUT_GRACE_MS = 500;

/**
 * Runs the command and waits until it has ended. It goes through the shell as it stands in the config: nothing from a page
 * or from the model is ever put into it. What it leaves running, such as a server it started again, goes on.
 */
export async function restoreData(
  { command, directory }: RestoreCommand,
  { logger, redactor, signal }: { logger: Logger; redactor: Redactor; signal?: AbortSignal },
): Promise<void> {
  signal?.throwIfAborted();
  await logger.task(`Restoring the data: ${redactor.text(command)}`, async () => {
    const problem = await run(command, directory, signal);
    signal?.throwIfAborted();
    if (problem !== undefined) throw new RestoreDataError(`The data could not be restored: ${redactor.text(problem)}`);
  });
}

/** Resolves with what went wrong, or with nothing. */
function run(command: string, directory: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      shell: true,
      cwd: directory,
      env: withoutProviderKeys(process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      // A group of its own, so that all it started can be stopped with it.
      detached: process.platform !== 'win32',
    });
    let output = '';
    const collect = (chunk: Buffer): void => {
      output = (output + chunk.toString()).slice(-QUOTED_OUTPUT);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const stop = (): void => stopWithChildren(child);
    const finish = (problem?: string): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      // A server that the command left running may hold these open for good.
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(problem);
    };
    const timer = setTimeout(() => {
      stop();
      finish(`the command took longer than ${RESTORE_TIMEOUT_MS / 1000} seconds.`);
    }, RESTORE_TIMEOUT_MS);
    signal?.addEventListener('abort', stop, { once: true });
    child.once('error', ({ message }) => finish(message));
    child.once('exit', (code, killedBy) => {
      if (code === 0) return finish();
      const fail = (): void =>
        finish(`the command ended with ${killedBy ?? `code ${code}`}.${output.trim() ? ` ${output.trim()}` : ''}`);
      child.once('close', fail);
      setTimeout(fail, OUTPUT_GRACE_MS).unref();
    });
  });
}

function stopWithChildren({ pid }: ChildProcess): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' }).on('error', () => undefined);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // It has ended by itself meanwhile.
  }
}

/** The command has no use for the key of the model, so it does not get it. */
function withoutProviderKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keys = new Set(Object.values(PROVIDER_API_KEY_ENV));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !keys.has(name)));
}
