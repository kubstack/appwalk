import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What stays between two commands of a chat. It is on disk because the environment of a chat may end every program
 * while the user thinks about the setup or reads the result. */
export const CHAT_HOME = join(homedir(), '.appwalk');
const WALKS = join(CHAT_HOME, 'walks');
/** How long a walk that nobody uses is kept. Its setup may hold a login. */
const KEPT_FOR_MS = 24 * 60 * 60_000;

/** The files of one walk. Chats can share a computer, so each walk has its own, and a chat reaches it by its name. */
export interface WalkFiles {
  name: string;
  folder: string;
  setup: string;
  result: string;
  log: string;
  /** Where the commands and the running walk leave messages for each other. */
  mailbox: string;
}

export function walkFiles(name: string): WalkFiles {
  const folder = join(WALKS, name);
  return {
    name,
    folder,
    setup: join(folder, 'setup.json'),
    result: join(folder, 'result.txt'),
    log: join(folder, 'walk.log'),
    mailbox: join(folder, 'mailbox'),
  };
}

export function createWalk(): WalkFiles {
  const files = walkFiles(`walk-${randomBytes(3).toString('hex')}`);
  mkdirSync(files.folder, { recursive: true, mode: 0o700 });
  return files;
}

/** The walk of that name. Without a known name it says which walks there are, but never picks one: it may belong to
 * another chat. */
export function findWalk(name: string | undefined): WalkFiles {
  const walks = allWalks().filter(({ setup }) => existsSync(setup));
  const walk = walks.find((files) => files.name === name);
  if (walk) return walk;
  const problem = name === undefined ? 'Say which walk you mean' : `There is no walk "${name}"`;
  if (walks.length === 0) throw new Error(`${problem}. Nothing is prepared: use \`prepare\` first, it names the walk.`);
  const known = walks.map((files) => `- ${files.name}: ${readSetup(files).url as string}`).join('\n');
  throw new Error(
    `${problem}, with the name that \`prepare\` gave you, right after the command. The walks on this computer, some perhaps of other chats that you must leave alone:\n${known}`,
  );
}

export const readSetup = ({ setup }: WalkFiles) => JSON.parse(readFileSync(setup, 'utf8')) as Record<string, unknown>;

/** Removes what walks nobody uses any more left behind. */
export function removeOldWalks(isRunning: (files: WalkFiles) => boolean): void {
  // Versions up to 0.7.0 kept the one setup here, and nothing replaces it any more.
  rmSync(join(CHAT_HOME, 'setup.json'), { force: true });
  for (const files of allWalks()) {
    const lastUsed = Math.max(...[files.folder, files.mailbox].map(changedAt));
    if (Date.now() - lastUsed > KEPT_FOR_MS && !isRunning(files))
      rmSync(files.folder, { recursive: true, force: true });
  }
}

const allWalks = () => (existsSync(WALKS) ? readdirSync(WALKS).map(walkFiles) : []);
const changedAt = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
