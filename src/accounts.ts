import type { AuthInputs } from './auth-method.js';

/**
 * A test account of the application under test: one way to be signed in (a login, or a stored session), under a name.
 * Every run, flow and generated test belongs to exactly one account. The configured `auth` is the account named
 * `default`; further ones are declared under `accounts` and chosen per run.
 */
export const DEFAULT_ACCOUNT = 'default';

/**
 * The account that has no login: a run with it starts as an anonymous visitor even when the execution has logins. It
 * is a name like any other, so replay and the generated tests of the run stay signed out as well.
 */
export const NOBODY = 'nobody';

/** Lowercase, so a name is also a safe file-name part and an unambiguous environment-variable name. */
const ACCOUNT_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

export function isValidAccountName(name: string): boolean {
  return ACCOUNT_NAME_PATTERN.test(name);
}

/** The accounts of an execution by name. */
export type Accounts = Record<string, AuthInputs>;

/** The options an account is built from: the default account's flags and the named accounts of the config. */
export interface AccountSources {
  email?: string;
  password?: string;
  loginUrl?: string;
  storageStatePath?: string;
  accounts: Accounts;
}

/** Every account an execution knows, the default one included. The only place the two sources are combined. */
export function accountsOf(sources: AccountSources): Accounts {
  return {
    ...sources.accounts,
    [NOBODY]: {},
    [DEFAULT_ACCOUNT]: {
      email: sources.email,
      password: sources.password,
      loginUrl: sources.loginUrl,
      storageState: sources.storageStatePath,
    },
  };
}
