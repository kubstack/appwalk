import { existsSync, writeFileSync } from 'node:fs';
import { appLogger, setAppLogger } from '../logging/logger-state.js';
import { redactorForArgs } from '../execution/orchestrate.js';
import { Logger } from '../logging/logger.js';
import { findBrowser } from './browser.js';
import { checkedWalk, forgetLogin, type CheckedWalk, type WalkFiles } from './files.js';
import { accountsToSignInTo } from './login-settings.js';
import { answerRequests } from './mailbox.js';
import { readStoredWalk } from '../execution/stored-walk.js';
import { Recheck } from './recheck.js';
import { planCheck, planWalk } from './setup.js';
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
export async function runWalkProcess(settings: Record<string, unknown>, files: WalkFiles): Promise<void> {
  const checked = checkedWalk(settings);
  const walk = checked ? openRecheck(checked, files) : openWalk(settings, files);
  process.once('SIGTERM', () => walk.stop('The environment ended the walk.'));

  const stopAnswering = answerRequests(files.mailbox, (request) => answerTo(walk, request as WalkRequest));
  const result = await walk.result;
  writeFileSync(files.result, JSON.stringify(result));
  if (result.completed) forgetLogin(files);
  appLogger.info('The walk is over.');
  await stopAnswering();
}

function openRecheck({ checks, settings }: CheckedWalk, files: WalkFiles): Recheck {
  const options = planCheck(settings, readStoredWalk(checks).manifest.url);
  const url = settings.url === undefined ? undefined : options.url;
  return new Recheck({ walk: checks, url, login: options }, () => findBrowser(files.folder));
}

function openWalk(settings: Record<string, unknown>, files: WalkFiles): Walk {
  const args = planWalk(settings, files.session);
  const redactor = redactorForArgs(args);
  setAppLogger(new Logger('normal', undefined, {}, { redactor }));
  // A walk that was ended after signing in still has the session.
  const signIns = accountsToSignInTo(settings, args)
    .map((account) => ({ account, file: files.session(account) }))
    .filter(({ file }) => !existsSync(file));
  return new Walk({ args, signIns }, () => findBrowser(files.folder), redactor, IDLE_MS);
}

async function answerTo(
  walk: Walk | Recheck,
  { command, action = '', input = {}, full }: WalkRequest,
): Promise<Answer> {
  try {
    if (command === 'act') walk.act(action, input);
    if (command === 'finish') walk.finish();
    if (command === 'stop') walk.stop('The user stopped the walk.');
    return await walk.next(ANSWER_WITHIN_MS, full);
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), failed: true };
  }
}
