import { DEFAULT_ACCOUNT } from '../accounts.js';
import { usualAccountOf } from '../agent/personas.js';
import type { RunOptions } from '../execution/run-options.js';

/** Where the session of an account goes that the assistant signs in to. */
export type SessionFile = (account: string) => string;

type Settings = Record<string, unknown>;

/** The accounts of the settings that the assistant is to sign in to: `{"signIn": true}` in place of a login. */
export function assistedAccounts(settings: Settings): string[] {
  return Object.entries(loginsOf(settings))
    .filter(([, login]) => isRecord(login) && 'signIn' in login)
    .map(([account]) => account);
}

/** The same settings with the session that signing in will store in place of every `signIn`, which is all that the
 * rest of Appwalk has to know. */
export function withStoredSessions(settings: Settings, sessionFile: SessionFile): Settings {
  const stored = Object.fromEntries(
    assistedAccounts(settings).map((account) => {
      const login = loginsOf(settings)[account] as Settings;
      if (login.signIn !== true || Object.keys(login).length > 1) {
        throw new Error(
          'Write {"signIn": true} alone: what is needed to sign in is typed into the page, not into the settings.',
        );
      }
      return [account, { storageState: sessionFile(account) }];
    }),
  );
  const { [DEFAULT_ACCOUNT]: auth, ...accounts } = stored;
  return {
    ...settings,
    ...(auth ? { auth } : {}),
    ...(Object.keys(accounts).length > 0 ? { accounts: { ...(settings.accounts as Settings), ...accounts } } : {}),
  };
}

/** The accounts to sign in to before the first persona: those that some persona uses. */
export function accountsToSignInTo(settings: Settings, { runs = [] }: RunOptions): string[] {
  const used = new Set(runs.map(({ account, persona }) => account ?? usualAccountOf(persona)));
  return assistedAccounts(settings).filter((account) => used.has(account));
}

/** Whether a stored session still belongs to the settings, so that nobody has to sign in again. */
export function sameLogins(one: Settings, other: Settings): boolean {
  const key = ({ url, auth, accounts }: Settings) => JSON.stringify([url, auth, accounts]);
  return key(one) === key(other);
}

/** The settings without the logins that hold a password, or the same object when none does. */
export function withoutPasswords(settings: Settings): Settings {
  const withPassword = Object.entries(loginsOf(settings))
    .filter(([, login]) => isRecord(login) && 'password' in login)
    .map(([account]) => account);
  if (withPassword.length === 0) return settings;
  const { auth, accounts, ...rest } = settings;
  const kept = isRecord(accounts)
    ? Object.fromEntries(Object.entries(accounts).filter(([account]) => !withPassword.includes(account)))
    : {};
  return {
    ...rest,
    ...(auth !== undefined && !withPassword.includes(DEFAULT_ACCOUNT) ? { auth } : {}),
    ...(Object.keys(kept).length > 0 ? { accounts: kept } : {}),
  };
}

function loginsOf({ auth, accounts }: Settings): Settings {
  return { ...(isRecord(accounts) ? accounts : {}), [DEFAULT_ACCOUNT]: auth };
}

function isRecord(value: unknown): value is Settings {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
