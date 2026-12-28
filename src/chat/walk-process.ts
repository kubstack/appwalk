import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { platform } from 'node:os';
import { text as readText } from 'node:stream/consumers';
import type { CliArgs } from '../cli/args.js';
import { appLogger, setAppLogger } from '../cli/logger-state.js';
import { redactorForArgs } from '../cli/orchestrate.js';
import { Logger } from '../logging/logger.js';
import { findBrowser } from './browser.js';
import { RESULT_FILE, WALK_ADDRESS } from './files.js';
import { Walk, type Answer } from './walk.js';

/** Commands of a chat may be cut off after a minute or two, so an answer that takes longer is picked up later. */
const ANSWER_WITHIN_MS = 50_000;
const IDLE_MS = 30 * 60_000;

/** A command for the running walk. */
export interface WalkRequest {
  command: 'act' | 'finish' | 'look' | 'stop';
  action?: string;
  input?: Record<string, unknown>;
  full?: boolean;
}

/** Keeps the browser and the walk between the commands of a chat, each of which is a program of its own. Ends with the
 * walk, and leaves its result on disk. */
export async function runWalkProcess(args: CliArgs): Promise<void> {
  const redactor = redactorForArgs(args);
  setAppLogger(new Logger(args.logLevel, undefined, {}, { redactor }));
  const walk = new Walk(args, findBrowser, redactor, IDLE_MS);
  process.once('SIGTERM', () => walk.stop('The environment ended the walk.'));

  const server = createServer((request, response) => {
    void answerTo(walk, request).then((answer) => {
      response.setHeader('connection', 'close');
      response.end(JSON.stringify(answer));
    });
  });
  // A walk that was killed leaves its socket behind.
  if (platform() !== 'win32') rmSync(WALK_ADDRESS, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(WALK_ADDRESS, resolve);
  });

  const result = await walk.result;
  writeFileSync(RESULT_FILE, JSON.stringify(result));
  appLogger.info('The walk is over.');
  await new Promise((closed) => server.close(closed));
}

async function answerTo(walk: Walk, request: IncomingMessage): Promise<Answer> {
  try {
    const { command, action = '', input = {}, full } = JSON.parse(await readText(request)) as WalkRequest;
    if (command === 'act') walk.act(action, input);
    if (command === 'finish') walk.finish();
    if (command === 'stop') walk.stop('The user stopped the walk.');
    return await walk.next(ANSWER_WITHIN_MS, full);
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), failed: true };
  }
}
