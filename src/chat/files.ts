import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { withoutPasswords, type SessionFile } from './login-settings.js';

/** What stays between two commands of a chat. It is on disk because the environment of a chat may end every program
 * while the user thinks about the setup or reads the result. */
const CHAT_HOME = join(homedir(), '.appwalk');
const WALKS = join(CHAT_HOME, 'walks');
const SESSION = 'session-';
/** How long a walk that nobody uses is kept. Its setup may hold a login. */
const KEPT_FOR_MS = 24 * 60 * 60_000;

/** The files of one walk. Chats can share a computer, so each walk has its own, and a chat reaches it by its name. */
export interface WalkFiles {
  name: string;
  folder: string;
  setup: string;
  result: string;
  log: string;
  /** Where the session of an account is stored that the assistant signed in to. */
  session: SessionFile;
  /** Is there once the login of the walk was removed (`forgetLogin`). */
  loginForgotten: string;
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
    session: (account) => join(folder, `${SESSION}${account}.json`),
    loginForgotten: join(folder, 'login-forgotten'),
    mailbox: join(folder, 'mailbox'),
  };
}

/** What the setup of a check has beside its settings. */
export interface CheckedWalk {
  /** The folder of the earlier walk, which is checked again. */
  checks: string;
  settings: Record<string, unknown>;
}

/** The earlier walk that this one only checks again, or nothing for a walk that explores. */
export function checkedWalk({ checks, ...settings }: Record<string, unknown>): CheckedWalk | undefined {
  return typeof checks === 'string' ? { checks, settings } : undefined;
}

/** The files of a new walk. Nothing is on the disk until `saveSetup`. */
export function newWalk(): WalkFiles {
  return walkFiles(`walk-${randomBytes(3).toString('hex')}`);
}

/** Keeps the settings of a walk, which may hold a login. */
export function saveSetup({ folder, setup, loginForgotten }: WalkFiles, settings: Record<string, unknown>): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  rmSync(loginForgotten, { force: true });
  writeFileSync(setup, JSON.stringify(settings), { mode: 0o600 });
}

/** Forgets the sessions stored for a walk, so that the assistant signs in again. */
export function removeSessions({ folder }: WalkFiles): void {
  for (const name of readdirSync(folder)) if (name.startsWith(SESSION)) rmSync(join(folder, name));
}

/** Removes what a finished walk signed in with. One that was stopped or interrupted keeps it, so that its user can go on
 * without giving the login again. */
export function forgetLogin(files: WalkFiles): void {
  removeSessions(files);
  const settings = readSetup(files);
  const kept = withoutPasswords(settings);
  if (kept === settings) return;
  saveSetup(files, kept);
  writeFileSync(files.loginForgotten, '');
}

/** The walk of that name. Without a known name it says which walks there are, but never picks one: it may belong to
 * another chat. */
export function findWalk(name: string | undefined): WalkFiles {
  const walks = allWalks().filter(({ setup }) => existsSync(setup));
  const walk = walks.find((files) => files.name === name);
  if (walk) return walk;
  const problem = name === undefined ? 'Say which walk you mean' : `There is no walk "${name}"`;
  if (walks.length === 0) throw new Error(`${problem}. Nothing is prepared: use \`prepare\` first, it names the walk.`);
  const known = walks.map((files) => `- ${files.name}: ${describeSubject(readSetup(files))}`).join('\n');
  throw new Error(
    `${problem}, with the name that \`prepare\` gave you, right after the command. The walks on this computer, some perhaps of other chats that you must leave alone:\n${known}`,
  );
}

const describeSubject = ({ url, checks }: Record<string, unknown>): string =>
  typeof checks === 'string' ? `a check of ${checks}` : (url as string);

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
