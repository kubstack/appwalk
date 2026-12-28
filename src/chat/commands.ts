import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { text as readText } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { EXIT_CODES } from '../exit-codes.js';
import { CHAT_HOME, LOG_FILE, RESULT_FILE, SETUP_FILE } from './files.js';
import { guideText } from './guide.js';
import { askWalk, isWalkRunning } from './mailbox.js';
import { describeSetup, planWalk } from './setup.js';
import type { Answer } from './walk.js';
import { runWalkProcess, type WalkRequest } from './walk-process.js';

/** The command that `start` leaves running in the background. */
const WALK_COMMAND = 'walk';
const STARTS_WITHIN_MS = 30_000;

const WALK_IS_GONE =
  'There is no walk. Either none was started, or this environment ended it between two commands, or this is another terminal session. Go back to the session that started it, or use `start here` in a session that you keep open.';

/** `appwalk chat`: lets the assistant of a chat explore instead of a model with an API key. Each command prints what the
 * assistant should read. Returns the exit code. */
export async function runChatCommand([command, ...rest]: string[]): Promise<number> {
  if (command === WALK_COMMAND) {
    await runWalkProcess(planWalk(readSettings()));
    return EXIT_CODES.success;
  }
  const succeeded = await print(command, rest);
  if (succeeded && command === 'start' && rest[0] === 'here') await takeCommandsHere();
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
async function takeCommandsHere(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  let last = Promise.resolve(true);
  lines.on('line', (line) => {
    const [command, action, ...json] = line.trim().split(' ');
    if (!command) return;
    const rest = [action, json.join(' ')].filter((part) => part !== undefined && part !== '') as string[];
    last = last.then(() => print(command, rest));
  });
  while (isWalkRunning()) await delay(200);
  await last;
  lines.close();
}

async function run(command: string | undefined, rest: string[]): Promise<Answer> {
  switch (command) {
    case undefined:
    case '-h':
    case '--help':
      return { text: guideText() };
    case 'prepare':
      return prepare(await jsonFrom(rest[0]));
    case 'start':
      return start();
    case 'act':
      if (!rest[0]) throw new Error('Name an action, such as act click \'{"locator":"text=\\"Buy\\""}\'.');
      return ask({ command, action: rest[0], input: await jsonFrom(rest[1]) });
    case 'look':
      return ask({ command, full: rest[0] === 'full' });
    case 'finish':
    case 'stop':
      return ask({ command });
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

const readSettings = () => JSON.parse(readFileSync(SETUP_FILE, 'utf8')) as Record<string, unknown>;

function prepare(settings: Record<string, unknown>): Answer {
  const setup = describeSetup(planWalk(settings), settings);
  mkdirSync(CHAT_HOME, { recursive: true });
  // The settings may hold a login. An existing file would keep the mode it was made with.
  rmSync(SETUP_FILE, { force: true });
  writeFileSync(SETUP_FILE, JSON.stringify(settings), { mode: 0o600 });
  return {
    text: `Nothing has started. Show the user this whole setup in their language, say that all of it can be changed, and wait for their yes. Then use \`start\`.\n\n${setup}`,
  };
}

async function start(): Promise<Answer> {
  if (!existsSync(SETUP_FILE))
    throw new Error('Nothing is prepared. Use `prepare` first and show the user its result.');
  if (isWalkRunning()) {
    throw new Error('A walk is already running. Go on with it, or end it with `stop`.');
  }
  rmSync(RESULT_FILE, { force: true });
  const log = openSync(LOG_FILE, 'w');
  const walk = spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'chat', WALK_COMMAND], {
    detached: true,
    stdio: ['ignore', log, log],
  });
  walk.unref();
  const deadline = Date.now() + STARTS_WITHIN_MS;
  while (walk.exitCode === null && Date.now() < deadline) {
    const answer = (await askWalk({ command: 'look' })) as Answer | undefined;
    if (answer) return answer;
    await delay(200);
  }
  return finishedResult() ?? { text: `The walk did not start:\n${readFileSync(LOG_FILE, 'utf8')}`, failed: true };
}

/** Asks the running walk. When it has ended, its result is the answer to whatever is asked. */
async function ask(message: WalkRequest): Promise<Answer> {
  const answer = ((await askWalk(message)) as Answer | undefined) ?? finishedResult();
  if (!answer) throw new Error(WALK_IS_GONE);
  return answer;
}

function finishedResult(): Answer | undefined {
  return existsSync(RESULT_FILE) ? (JSON.parse(readFileSync(RESULT_FILE, 'utf8')) as Answer) : undefined;
}
