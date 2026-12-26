import { isSensitiveName } from './redaction.js';

/**
 * The secret values a browser session holds, read from a Playwright storage state: every cookie value, and the values
 * localStorage and IndexedDB keep under a name that marks a secret (`isSensitiveName`: `token`, `auth`, `session`, …),
 * at any depth of a stored object. The rest of that storage is the application's own data (the signed-in user's
 * name, a cart, settings), which the page shows: learned as secrets, it would be blanked in every snapshot, locator
 * and test written from them. A JSON Web Token is blanked wherever it appears, whatever it is stored under. Names,
 * domains and paths are not secrets and are left out, or the application's own address would be blanked too.
 */

/** Shorter values (`true`, `1`, `en`) are flags and settings; blanking them would damage ordinary text. */
export const MIN_SESSION_SECRET_LENGTH = 8;

interface StorageStateLike {
  cookies?: Array<{ value?: unknown }>;
  origins?: Array<{
    localStorage?: Array<{ name?: unknown; value?: unknown }>;
    indexedDB?: Array<{ stores?: Array<{ records?: Array<{ value?: unknown }> }> }>;
  }>;
}

/** The strings inside a stored value that sit under a name marking a secret (`secret`: under one already). A token
 * is often stored as a JSON object, so a string that parses is read into too: the parts are what shows up elsewhere. */
function secretsIn(value: unknown, secret: boolean, into: Set<string>): void {
  if (typeof value === 'string') {
    if (secret) into.add(value);
    if (/^\s*[[{]/.test(value)) {
      try {
        secretsIn(JSON.parse(value), secret, into);
      } catch {
        // Not JSON after all; the whole string is already kept when it is a secret.
      }
    }
  } else if (Array.isArray(value)) {
    for (const item of value) secretsIn(item, secret, into);
  } else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) secretsIn(item, secret || isSensitiveName(name), into);
  }
}

export function storageStateSecrets(state: StorageStateLike): string[] {
  const found = new Set<string>();
  for (const cookie of state.cookies ?? []) secretsIn(cookie.value, true, found);
  for (const origin of state.origins ?? []) {
    for (const item of origin.localStorage ?? []) {
      secretsIn(item.value, typeof item.name === 'string' && isSensitiveName(item.name), found);
    }
    for (const database of origin.indexedDB ?? []) {
      for (const store of database.stores ?? []) {
        for (const record of store.records ?? []) secretsIn(record.value, false, found);
      }
    }
  }
  return [...found].filter((secret) => secret.length >= MIN_SESSION_SECRET_LENGTH);
}
