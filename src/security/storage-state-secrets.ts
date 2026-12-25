/**
 * The secret values a browser session holds, read from a Playwright storage state: cookie values, localStorage
 * values and the values stored in IndexedDB. Names, domains and paths are not secrets and are left out, or the
 * application's own address would be blanked wherever it appears.
 */

/** Shorter values (`true`, `1`, `en`) are flags and settings; blanking them would damage ordinary text. */
export const MIN_SESSION_SECRET_LENGTH = 8;

interface StorageStateLike {
  cookies?: Array<{ value?: unknown }>;
  origins?: Array<{
    localStorage?: Array<{ value?: unknown }>;
    indexedDB?: Array<{ stores?: Array<{ records?: Array<{ value?: unknown }> }> }>;
  }>;
}

/** The strings inside a stored value. A token is often stored as a JSON object, so one that parses is read
 * into too: the parts are what shows up elsewhere. */
function stringsIn(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    into.add(value);
    if (/^\s*[[{]/.test(value)) {
      try {
        stringsIn(JSON.parse(value), into);
      } catch {
        // Not JSON after all; the whole string is already kept.
      }
    }
  } else if (Array.isArray(value)) {
    for (const item of value) stringsIn(item, into);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) stringsIn(item, into);
  }
}

export function storageStateSecrets(state: StorageStateLike): string[] {
  const found = new Set<string>();
  for (const cookie of state.cookies ?? []) stringsIn(cookie.value, found);
  for (const origin of state.origins ?? []) {
    for (const item of origin.localStorage ?? []) stringsIn(item.value, found);
    for (const database of origin.indexedDB ?? []) {
      for (const store of database.stores ?? []) {
        for (const record of store.records ?? []) stringsIn(record.value, found);
      }
    }
  }
  return [...found].filter((secret) => secret.length >= MIN_SESSION_SECRET_LENGTH);
}
