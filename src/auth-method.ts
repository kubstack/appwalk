import { DEFAULT_ACCOUNT } from './accounts.js';

/** How a run authenticates against the application under test. */
export type AuthMethod = 'storageState' | 'credentials' | 'anonymous';

export interface AuthInputs {
  storageState?: string;
  email?: string;
  password?: string;
  /** The page with the login form, when it is not found from the start page. */
  loginUrl?: string;
}

/**
 * The one place that decides how to authenticate. A stored session beats credentials: it is the only
 * option for SSO, MFA, or CAPTCHA logins, and a form login on top of already-authenticated state would
 * only fail. The live run and the generated suite both ask this, so they cannot disagree.
 */
export function resolveAuthMethod(auth: AuthInputs): AuthMethod {
  if (auth.storageState) return 'storageState';
  if (auth.email && auth.password) return 'credentials';
  return 'anonymous';
}

/**
 * A user-facing note when credentials were supplied but will not be used, else undefined. The default account is
 * named by the options that supply it; another one by its name.
 */
export function ignoredCredentialsNotice(auth: AuthInputs, account?: string): string | undefined {
  if (!auth.storageState || (!auth.email && !auth.password)) return undefined;
  return account && account !== DEFAULT_ACCOUNT
    ? `Account "${account}" has both a stored session and credentials. The stored session is used and the credentials are ignored.`
    : 'Both a stored session (--storage-state) and credentials were provided. The stored session is used and the credentials are ignored.';
}
