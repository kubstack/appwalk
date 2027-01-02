import { spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { text as readText } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { EXIT_CODES } from '../exit-codes.js';
import {
  checkedWalk,
  findWalk,
  newWalk,
  readSetup,
  removeOldWalks,
  removeSessions,
  saveSetup,
  type WalkFiles,
} from './files.js';
import { ASK_FOR_CONSENT, guideText } from './guide.js';
import { sameLogins } from './login-settings.js';
import { askWalk, isWalkRunning } from './mailbox.js';
import { describeSetup, planCheck, planWalk } from './setup.js';
import { assertSiteAllowed } from './site-access.js';
import type { Answer } from './walk.js';
import type { WalkRequest } from './walk-process.js';

/** The command that `start` leaves running in the background. */
const WALK_COMMAND = 'walk';
const STARTS_WITHIN_MS = 30_000;

const WALK_IS_GONE =
  'This walk is not running. Either it was not started, or this environment ended it between two commands, or this is another terminal session. Go back to the session that started it, or use `start here` in a session that you keep open.';

/** `appwalk chat`: lets the assistant of a chat explore instead of a model with an API key. Each command prints what the
 * assistant should read. Returns the exit code. */
export async function runChatCommand([command, ...rest]: string[]): Promise<number> {
  if (command === WALK_COMMAND) {
    const files = findWalk(rest[0]);
    // Only this command keeps a browser. Those during the walk stay quick to start without its library.
    const { runWalkProcess } = await import('./walk-process.js');
    await runWalkProcess(readSetup(files), files);
    return EXIT_CODES.success;
  }
  const succeeded = await print(command, rest);
  if (succeeded && command === 'start' && rest[1] === 'here') await takeCommandsHere(findWalk(rest[0]));
  return succeeded ? EXIT_CODES.success : EXIT_CODES.executionError;
}

/** Runs a command and prints its answer. Returns whether it succeeded. */
async function print(command: string | undefined, rest: string[]): Promise<boolean> {
  const answer = await run(command, rest).catch((error: unknown): Answer => ({
    text: error instanceof Error ? error.message : String(error),
    failed: true,
  }));
  process.stdout.write(`${answer.text}\n`);
  return !answer.failed;
}

/** Keeps this program open as long as the walk, for an environment that ends the background programs of a command
 * together with it. Meanwhile it takes further commands, one on each line, with their JSON at the end. */
async function takeCommandsHere({ mailbox }: WalkFiles): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  let last = Promise.resolve(true);
  lines.on('line', (line) => {
    const [command, walk, action, ...json] = line.trim().split(' ');
    if (!command) return;
    const rest = [walk, action, withoutQuotes(json.join(' '))].filter(
      (part) => part !== undefined && part !== '',
    ) as string[];
    last = last.then(() => print(command, rest));
  });
  while (isWalkRunning(mailbox)) await delay(200);
  await last;
  lines.close();
}

/** The quotes around JSON that a shell takes away, and no shell reads a line typed here. */
const withoutQuotes = (json: string): string => json.trim().replace(/^'(.*)'$/s, '$1');

async function run(command: string | undefined, rest: string[]): Promise<Answer> {
  switch (command) {
    case undefined:
    case '-h':
    case '--help':
      return { text: guideText() };
    case 'prepare':
      return rest.length > 1 ? prepare(await jsonFrom(rest[1]), findWalk(rest[0])) : prepare(await jsonFrom(rest[0]));
    case 'start':
      return start(findWalk(rest[0]));
    case 'check':
      return check(rest[0], await jsonFrom(rest[1]));
    case 'act': {
      const files = findWalk(rest[0]);
      const action = rest[1];
      if (!action) {
        throw new Error(`Name an action, such as act ${files.name} click '{"locator":"text=\\"Buy\\""}'.`);
      }
      return ask(files, { command, action, input: await jsonFrom(rest[2]) });
    }
    case 'look':
      return ask(findWalk(rest[0]), { command, full: rest[1] === 'full' });
    case 'finish':
    case 'stop':
      return ask(findWalk(rest[0]), { command });
    default:
      throw new Error(`There is no command "${command}". Use \`appwalk chat\` without one to read how it works.`);
  }
}

/** `-` stands for the standard input, for JSON that a shell would take apart. */
async function jsonFrom(argument = '{}'): Promise<Record<string, unknown>> {
  const json = argument === '-' ? await readText(process.stdin) : argument;
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `This is not valid JSON: ${(error as Error).message}. If the shell changed it, pass it on standard input with - in its place.`,
      { cause: error },
    );
  }
  throw new Error('The JSON must be an object.');
}

/** Prepares a new walk, or changes the setup of one that was prepared before. */
async function prepare(settings: Record<string, unknown>, prepared?: WalkFiles): Promise<Answer> {
  // These come first: without the site or a browser, whatever else is missing does not matter yet.
  if (typeof settings.url === 'string' && URL.canParse(settings.url)) await assertSiteAllowed(settings.url);
  await assertBrowserAvailable();
  const files = prepared ?? newWalk();
  const setup = describeSetup(planWalk(settings, files.session), settings);
  removeOldWalks(({ mailbox }) => isWalkRunning(mailbox));
  if (prepared && !sameLogins(readSetup(prepared), settings)) removeSessions(prepared);
  saveSetup(files, settings);
  return {
    text: `This walk is called ${files.name}. Every further command needs that name, because other chats may have walks on this computer too. Nothing has started. Show the user this whole setup in their language, ${ASK_FOR_CONSENT} Then use \`start ${files.name}\`, or \`prepare ${files.name}\` with all settings again to change them.\n\n${setup}`,
  };
}

/** Loads the browser library, which the commands during a walk do without. */
async function assertBrowserAvailable(): Promise<void> {
  const browser = await import('./browser.js');
  await browser.assertBrowserAvailable();
}

/** Repeats what an earlier walk had confirmed. There is nothing to decide in it, so it starts at once. */
async function check(folder: string | undefined, settings: Record<string, unknown>): Promise<Answer> {
  if (!folder) throw new Error('Name the folder of the earlier walk, the one with its report.html.');
  const checks = resolve(folder);
  // Reading a walk loads the browser library, which the other commands do without.
  const { readStoredWalk } = await import('../execution/stored-walk.js');
  const { url } = planCheck(settings, readStoredWalk(checks).manifest.url);
  await assertSiteAllowed(url);
  await assertBrowserAvailable();
  removeOldWalks(({ mailbox }) => isWalkRunning(mailbox));
  const files = newWalk();
  saveSetup(files, { ...settings, checks });
  const answer = await start(files);
  return { ...answer, text: `This check is called ${files.name}.\n\n${answer.text}` };
}

async function start(files: WalkFiles): Promise<Answer> {
  if (isWalkRunning(files.mailbox)) {
    throw new Error('This walk is already running. Go on with it, or end it with `stop`.');
  }
  if (existsSync(files.loginForgotten)) {
    if (checkedWalk(readSetup(files))) {
      throw new Error(
        'This check has finished, and Appwalk then removed the login it was given. Use `check` again with all settings.',
      );
    }
    throw new Error(
      `This walk has finished, and Appwalk then removed the login it was given. To walk again, use \`prepare ${files.name}\` with all settings, the login included, then \`start\`.`,
    );
  }
  rmSync(files.result, { force: true });
  const log = openSync(files.log, 'w');
  const walk = spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'chat', WALK_COMMAND, files.name], {
    detached: true,
    stdio: ['ignore', log, log],
  });
  walk.unref();
  const deadline = Date.now() + STARTS_WITHIN_MS;
  while (walk.exitCode === null && Date.now() < deadline) {
    const answer = (await askWalk(files.mailbox, { command: 'look' })) as Answer | undefined;
    if (answer) return answer;
    await delay(200);
  }
  return finishedResult(files) ?? { text: `The walk did not start:\n${readFileSync(files.log, 'utf8')}`, failed: true };
}

/** Asks the running walk. When it has ended, its result is the answer to whatever is asked. */
async function ask(files: WalkFiles, message: WalkRequest): Promise<Answer> {
  const answer = ((await askWalk(files.mailbox, message)) as Answer | undefined) ?? finishedResult(files);
  if (!answer) throw new Error(WALK_IS_GONE);
  return answer;
}

function finishedResult({ result }: WalkFiles): Answer | undefined {
  return existsSync(result) ? (JSON.parse(readFileSync(result, 'utf8')) as Answer) : undefined;
}
