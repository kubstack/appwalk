import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MAILBOX } from './files.js';

/** How a command reaches the running walk: through files, because the environment of a chat may forbid programs to
 * connect to each other, even on the same computer. A command leaves a request and waits for the answer of that name. */
const ALIVE = join(MAILBOX, 'alive');
const REQUEST = '.request';
const LOOK_EVERY_MS = 50;
const SIGN_OF_LIFE_EVERY_MS = 1_000;
/** A walk that gave no sign of life for this long was ended from outside. */
const GONE_AFTER_MS = 10_000;

const answerFile = (id: string) => join(MAILBOX, `${id}.answer`);

/** Nobody reads half a file: it gets its name when it is complete. */
function put(file: string, content: unknown): void {
  writeFileSync(`${file}.part`, JSON.stringify(content), { mode: 0o600 });
  renameSync(`${file}.part`, file);
}

function take(file: string): unknown {
  const content: unknown = JSON.parse(readFileSync(file, 'utf8'));
  rmSync(file);
  return content;
}

/** Whether a walk is there to answer. */
export function isWalkRunning(): boolean {
  const sign = statSync(ALIVE, { throwIfNoEntry: false });
  return sign !== undefined && Date.now() - sign.mtimeMs < GONE_AFTER_MS;
}

/** Answers what the commands ask, until the returned function is called. It lets the answers under way finish. */
export function answerRequests(answer: (request: unknown) => Promise<unknown>): () => Promise<void> {
  // What an earlier walk left behind is not for this one, and what is written here may hold what was typed on a page.
  rmSync(MAILBOX, { recursive: true, force: true });
  mkdirSync(MAILBOX, { recursive: true, mode: 0o700 });
  const underWay = new Set<Promise<void>>();
  const giveSign = () => writeFileSync(ALIVE, '');
  const look = () => {
    for (const name of readdirSync(MAILBOX).filter((file) => file.endsWith(REQUEST))) {
      const reply = answer(take(join(MAILBOX, name)))
        .then((content) => put(answerFile(name.slice(0, -REQUEST.length)), content))
        .finally(() => underWay.delete(reply));
      underWay.add(reply);
    }
  };
  giveSign();
  const signs = setInterval(giveSign, SIGN_OF_LIFE_EVERY_MS);
  const looks = setInterval(look, LOOK_EVERY_MS);
  return async () => {
    clearInterval(looks);
    await Promise.all(underWay);
    clearInterval(signs);
    rmSync(ALIVE, { force: true });
  };
}

/** The answer of the running walk, or nothing when none is running. */
export async function askWalk(request: unknown): Promise<unknown> {
  if (!isWalkRunning()) return undefined;
  const id = randomUUID();
  put(join(MAILBOX, `${id}${REQUEST}`), request);
  while (isWalkRunning()) {
    if (existsSync(answerFile(id))) return take(answerFile(id));
    await delay(LOOK_EVERY_MS);
  }
  // The walk may have answered as the last thing it did.
  return existsSync(answerFile(id)) ? take(answerFile(id)) : undefined;
}
