import { homedir } from 'node:os';
import { join } from 'node:path';

/** What stays between two commands of a chat. It is on disk because the environment of a chat may end every program
 * while the user thinks about the setup or reads the result. */
export const CHAT_HOME = join(homedir(), '.appwalk');
export const SETUP_FILE = join(CHAT_HOME, 'setup.json');
export const RESULT_FILE = join(CHAT_HOME, 'result.txt');
export const LOG_FILE = join(CHAT_HOME, 'walk.log');

/** Where the commands and the running walk leave messages for each other. */
export const MAILBOX = join(CHAT_HOME, 'walk');
